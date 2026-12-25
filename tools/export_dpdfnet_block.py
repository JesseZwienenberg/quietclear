#!/usr/bin/env python3
"""Rebuild the official streaming DPDFNet-2 48 kHz ONNX file as a block model.

The published ONNX model handles one 10 ms frame per call and passes a 56k-float
state through every call. That is right for live audio and slow for files. This
script takes the very same weights and lays them out so that one call handles
T frames. Outputs match the streaming model to float precision (see --check).

  in : erb   [1,1,T+6,481]  normalised log magnitude (6 = history the convs need)
       spec  [1,2,T+6,96]   normalised complex spectrum
       h_*                  GRU states
  out: mask  [T,481]        magnitude gain per bin
       coefs [T,96,10]      5-tap complex deep filter for the lowest 96 bins
       hn_*                 GRU states

Usage: export_dpdfnet_block.py streaming.onnx out.onnx [--check]
"""
import sys
import numpy as np
import onnx
from onnx import TensorProto as TP, helper as H, numpy_helper as N

src, dst = sys.argv[1:3]
m0 = onnx.load(src)
W = {i.name: N.to_array(i) for i in m0.graph.initializer}
BY_NODE = {n.name: [W[i] for i in n.input if i in W] for n in m0.graph.node}
nodes, inits, seen = [], [], {}


def const(a, name=None):
    a = np.asarray(a)
    if a.dtype == np.float64:
        a = a.astype(np.float32)
    key = (a.shape, a.dtype.str, a.tobytes())
    if key in seen:
        return seen[key]
    name = name or f"k{len(inits)}"
    inits.append(N.from_array(a.copy(), name))
    seen[key] = name
    return name


def op(t, *inp, n=1, **kw):
    out = [f"t{len(nodes)}_{i}" for i in range(n)]
    nodes.append(H.make_node(t, list(inp), out, name=f"{t}_{len(nodes)}", **kw))
    return out[0] if n == 1 else out


def reshape(x, *s):
    return op("Reshape", x, const(np.array(s, np.int64)))


def slice_t(x, start, axis=2):
    return op("Slice", x, const(np.array([start], np.int64)), const(np.array([2**31 - 1], np.int64)),
              const(np.array([axis], np.int64)))


def conv(x, w, b=None, group=1, stride=1, fpad=None):
    fpad = w.shape[3] // 2 if fpad is None else fpad
    inp = [x, const(w)] + ([const(b)] if b is not None else [])
    return op("Conv", *inp, group=group, strides=[1, stride], pads=[0, fpad, 0, fpad], kernel_shape=list(w.shape[2:]))


def by(name):
    return BY_NODE[f"/model/{name}/Conv"]


def dw_pw(x, base, stride):
    w = W[f"model.enc.{base}.0.weight"]
    x = conv(x, w, group=64, stride=stride)
    pw, b = by(f"enc/{base}/{base}.1")
    return op("Relu", conv(x, pw, b))


def grouped(x, prefix, groups):
    """[T, G*I] -> [T, G*O], one batched MatMul instead of G separate Gemms."""
    w = np.stack([W[f"{prefix}.layers.{g}.weight"].T for g in range(groups)])  # G,I,O
    b = np.concatenate([W[f"{prefix}.layers.{g}.bias"] for g in range(groups)])
    g, i, o = w.shape
    x = op("Transpose", reshape(x, -1, g, i), perm=[1, 0, 2])  # G,T,I
    x = op("Transpose", op("MatMul", x, const(w)), perm=[1, 0, 2])
    return op("Add", reshape(x, -1, g * o), const(b))


def gru_time(x, prefix, h):
    """x [T,B,I]; torch cell weights are r,z,n and ONNX wants z,r,h."""
    def zrh(a):
        r, z, n = np.split(a, 3, 0)
        return np.concatenate([z, r, n], 0)
    wi, wh = zrh(W[f"{prefix}.weight_ih"]), zrh(W[f"{prefix}.weight_hh"])
    b = np.concatenate([zrh(W[f"{prefix}.bias_ih"]), zrh(W[f"{prefix}.bias_hh"])])
    y, hn = op("GRU", x, const(wi[None]), const(wh[None]), const(b[None]), "", h, n=2,
               hidden_size=wh.shape[1], linear_before_reset=1)
    return op("Squeeze", y, const(np.array([1], np.int64))), hn


states = []


def state(name, batch, hid):
    states.append((name, batch, hid))
    return f"h_{name}"


def finish_state(name, hn):
    nodes.append(H.make_node("Identity", [hn], [f"hn_{name}"], name=f"out_{name}"))


def layernorm(x, p):
    return op("LayerNormalization", x, const(W[p + ".weight"]), const(W[p + ".bias"]), axis=-1, epsilon=1e-5)


def dprnn(x, which, F):
    """x [1,64,T,F] -> same."""
    x = op("Transpose", reshape(x, 64, -1, F), perm=[1, 2, 0])  # T,F,64
    for k in range(2):
        p = f"model.enc.dprnn_{which}.blocks.{k}"
        nn = f"/model/enc/dprnn_{which}/blocks.{k}"
        w, r, b = BY_NODE[f"{nn}/intra_gru/GRU"]
        s = op("Transpose", x, perm=[1, 0, 2])  # F,T,64
        y, _ = op("GRU", s, const(w), const(r), const(b), n=2, hidden_size=64, linear_before_reset=1,
                  direction="bidirectional")  # F,2,T,64
        y = reshape(op("Transpose", y, perm=[2, 0, 1, 3]), -1, F, 128)
        y = op("Add", op("MatMul", y, const(BY_NODE[f"{nn}/fc_intra/MatMul"][0])), const(W[p + ".fc_intra.bias"]))
        x = op("Add", x, layernorm(y, p + ".ln_intra"))
        name = f"{which}{k}"
        y, hn = gru_time(x, p + ".inter_gru.grucell", state(name, F, 64))
        finish_state(name, hn)
        y = op("Add", op("MatMul", y, const(W[p + ".fc_inter.weight"].T)), const(W[p + ".fc_inter.bias"]))
        x = op("Add", x, layernorm(y, p + ".ln_inter"))
    return x  # T,F,64


def gru256(x, prefix, name):
    y, hn = gru_time(reshape(x, -1, 1, 256), prefix, state(name, 1, 256))
    finish_state(name, hn)
    return reshape(y, -1, 256)


# --- encoder ---
ew, eb = by("enc/erb_conv0/erb_conv0.1")
erb480 = op("Slice", "erb", const(np.array([0], np.int64)), const(np.array([480], np.int64)), const(np.array([3], np.int64)))
e0 = op("Relu", conv(slice_t(erb480, 4), ew, eb))  # only the last T frames are needed here
e1 = dw_pw(e0, "erb_conv1", 3)
e2 = dw_pw(e1, "erb_conv2", 2)
e3 = dw_pw(e2, "erb_conv3", 2)
c0w = np.concatenate([W["model.enc.df_conv0.1.convs.0.weight"], W["model.enc.df_conv0.1.convs.1.weight"]], 0)
pw, b = by("enc/df_conv0/df_conv0.2")
c0 = op("Relu", conv(conv("spec", c0w, group=2), pw, b))  # T+4 frames
c1 = dw_pw(slice_t(c0, 4), "df_conv1", 2)
emb = op("Relu", grouped(reshape(dprnn(e3, "erb", 40), -1, 2560), "model.enc.erb_fc_emb.0", 32))
cemb = op("Relu", grouped(reshape(dprnn(c1, "df", 48), -1, 3072), "model.enc.df_fc_emb.0", 32))
emb = op("Concat", emb, cemb, axis=-1)
x = op("Relu", grouped(emb, "model.enc.emb_gru.linear_in.0", 16))
x = gru256(x, "model.enc.emb_gru.gru.0.grucell", "enc")
emb = op("Relu", grouped(x, "model.enc.emb_gru.linear_out.0", 16))

# --- gain decoder ---
x = op("Relu", grouped(emb, "model.erb_dec.emb_gru.linear_in.0", 16))
x = gru256(x, "model.erb_dec.emb_gru.gru.0.grucell", "gd0")
x = gru256(x, "model.erb_dec.emb_gru.gru.1.grucell", "gd1")
x = op("Relu", grouped(x, "model.erb_dec.emb_gru.linear_out.0", 16))
x = op("Relu", grouped(x, "model.erb_dec.erb_fc_emb.0", 32))
x = op("Unsqueeze", op("Transpose", reshape(x, -1, 40, 64), perm=[2, 0, 1]), const(np.array([0], np.int64)))


def up(x, skip, lvl, s, F):
    w, b = by(f"erb_dec/conv{lvl}p/conv{lvl}p.0")
    x = op("Add", op("Relu", conv(skip, w, b, group=64)), x)
    # sub-pixel: s depthwise convs interleaved over frequency
    ws = np.stack([W[f"model.erb_dec.convt{lvl}.0.convs.{i}.weight"] for i in range(s)], 1).reshape(64 * s, 1, 1, 3)
    y = conv(x, ws, group=64)  # channels ordered c0s0 c0s1 .. -> [1,64,s,T,F]
    y = op("Transpose", reshape(y, 64, s, -1, F), perm=[0, 2, 3, 1])
    y = reshape(y, 1, 64, -1, F * s)
    pw, b = by(f"erb_dec/convt{lvl}/convt{lvl}.1")
    return op("Relu", conv(y, pw, b))


x = up(x, e3, 3, 2, 40)
x = up(x, e2, 2, 2, 80)
x = up(x, e1, 1, 3, 160)
w, b = by("erb_dec/conv0p/conv0p.0")
x = op("Add", op("Relu", conv(e0, w, b, group=64)), x)
w, b = by("erb_dec/conv0_out/conv0_out.0")
mask = reshape(op("Sigmoid", conv(x, w, b)), -1, 480)
last = op("Slice", mask, const(np.array([478], np.int64)), const(np.array([479], np.int64)), const(np.array([1], np.int64)))
nodes.append(H.make_node("Concat", [mask, last], ["mask"], axis=1, name="out_mask"))

# --- deep filter decoder ---
x = op("Relu", grouped(emb, "model.df_dec.df_gru.linear_in.0", 8))
x = gru256(x, "model.df_dec.df_gru.gru.0.grucell", "df0d")
x = gru256(x, "model.df_dec.df_gru.gru.1.grucell", "df1d")
x = op("Add", x, grouped(emb, "model.df_dec.df_skip", 16))
x = reshape(op("Tanh", grouped(x, "model.df_dec.df_out.0", 16)), -1, 96, 10)
w = np.concatenate([W[f"model.df_dec.df_convp.1.convs.{i}.weight"] for i in range(2)], 0)
pw, b = by("df_dec/df_convp/df_convp.2")
p = op("Relu", conv(conv(c0, w, group=2, fpad=0), pw, b))
p = op("Transpose", reshape(p, 10, -1, 96), perm=[1, 2, 0])
nodes.append(H.make_node("Add", [x, p], ["coefs"], name="out_coefs"))

f = TP.FLOAT
vi = H.make_tensor_value_info
g = H.make_graph(
    nodes, "dpdfnet2_48k_block",
    [vi("erb", f, [1, 1, "T6", 481]), vi("spec", f, [1, 2, "T6", 96])] + [vi(f"h_{n}", f, [1, b, h]) for n, b, h in states],
    [vi("mask", f, ["T", 481]), vi("coefs", f, ["T", 96, 10])] + [vi(f"hn_{n}", f, [1, b, h]) for n, b, h in states],
    inits)
m = H.make_model(g, opset_imports=[H.make_opsetid("", 17)], ir_version=8, producer_name="quietclear")
meta = {p.key: p.value for p in m0.metadata_props}
H.set_model_props(m, {k: meta[k] for k in ("spec_norm_init", "erb_norm_init", "profile")} |
                  {"source": "https://github.com/ceva-ip/DPDFNet (Apache-2.0), dpdfnet2_48khz_hr, re-laid out for blocks"})
onnx.checker.check_model(m)
onnx.save(m, dst)
print("saved", dst, len(nodes), "nodes; states", states)

if "--check" in sys.argv:
    import time
    import onnxruntime as ort
    so = ort.SessionOptions(); so.intra_op_num_threads = 1
    A, B = ort.InferenceSession(src, so), ort.InferenceSession(dst, so)
    rng = np.random.default_rng(0)
    T = 200
    env = np.exp(1.5 * np.sin(np.arange(T) / 7))[:, None, None] * 2e-3
    X = (rng.standard_normal((T, 481, 2)) * env / (1 + np.arange(481) / 40)[None, :, None]).astype(np.float32)
    mu = np.array(meta["erb_norm_init"].split(","), np.float32); s = np.array(meta["spec_norm_init"].split(","), np.float32)
    st = np.zeros(int(meta["state_size"]), np.float32); st[:481] = mu; st[481:577] = s
    ref = []
    t0 = time.time()
    for t in range(T):
        o, st = A.run(None, {"spec": X[None, t:t + 1] * 960, "state_in": st}); ref.append(o[0, 0] / 960)  # that file scales by 1/960 itself
    ta = time.time() - t0
    ref = np.stack(ref)
    a = 0.98
    E = np.zeros((T, 481), np.float32); S = np.zeros((T, 96, 2), np.float32)
    mag = np.sqrt((X ** 2).sum(-1)); db = 10 * np.log10(mag + 1e-10)
    for t in range(T):
        mu = a * mu + (1 - a) * db[t]; E[t] = (db[t] - mu) / 40
        s = a * s + (1 - a) * mag[t, :96]; S[t] = X[t, :96] / np.sqrt(s + 1e-12)[:, None]
    hs = {f"h_{n}": np.zeros((1, b, h), np.float32) for n, b, h in states}
    E = np.concatenate([np.zeros((6, 481), np.float32), E]); S = np.concatenate([np.zeros((6, 96, 2), np.float32), S])
    M, C = [], []
    tb = 0
    for c in range(0, T, 100):
        t0 = time.time()
        o = B.run(None, {"erb": E[None, None, c:c + 106], "spec": S[c:c + 106].transpose(2, 0, 1)[None], **hs})
        tb += time.time() - t0
        M.append(o[0]); C.append(o[1]); hs = {f"h_{n}": o[2 + i] for i, (n, _, _) in enumerate(states)}
    M, C = np.concatenate(M), np.concatenate(C)
    Z = (X[..., 0] + 1j * X[..., 1]); out = np.zeros((T, 481), complex)
    # step t of the streaming model yields frame t-4: mask(j+2) on frame j, coefs(j+2) over j-2..j+2
    mk = np.zeros_like(Z); mk[:T - 2] = Z[:T - 2] * M[2:]
    cc = C[..., 0::2] + 1j * C[..., 1::2]
    for t in range(4, T):
        j = t - 4
        fr = np.stack([mk[j + k] if j + k >= 0 else 0 * mk[0] for k in range(-2, 3)])[:, :96]
        out[t, :96] = (fr * cc[j + 2].T).sum(0); out[t, 96:] = mk[j, 96:]
    r = ref[..., 0] + 1j * ref[..., 1]
    print("max abs diff", np.abs(out[4:] - r[4:]).max(), "ref max", np.abs(r).max(), "rel rms", np.sqrt((np.abs(out[4:] - r[4:]) ** 2).mean() / (np.abs(r[4:]) ** 2).mean()))
    print(f"ms/frame streaming {ta / T * 1e3:.2f} block {tb / T * 1e3:.2f}")
