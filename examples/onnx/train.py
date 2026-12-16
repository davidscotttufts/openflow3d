"""Train a small dispatch network and export it twice: dispatch.onnx and dispatch.json.

    pip install scikit-learn skl2onnx packaging
    python examples/onnx/train.py

The teacher is the fleet.linear rule that `npx tsx bench/dispatch.ts --json corridor reserve`
trains (CMA-ES, seeds 1-5). scikit-learn fits a network to its scores, and skl2onnx writes the
ONNX file. The JSON file holds the same weights for `fleet.mlp`, so run.mjs can compare the two.
"""
import json
from pathlib import Path

import numpy as np
from skl2onnx import to_onnx
from sklearn.neural_network import MLPRegressor
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE = Path(__file__).parent
WEIGHTS = np.array([-5.0, -0.47081534220455, 4.356681841183963, -1.597200995339565])
SCALE = np.array([0.05, 0.005, 0.2, 0.2])

# Features of one choice: distance (m), oldest wait (s), loads waiting, loads unclaimed.
rng = np.random.default_rng(1)
n = 20_000
waiting = rng.integers(1, 9, n)
x = np.column_stack([rng.uniform(0, 90, n), rng.uniform(0, 1500, n), waiting, rng.integers(0, 9, n) % (waiting + 1)])
y = (x * SCALE) @ WEIGHTS

model = make_pipeline(StandardScaler(), MLPRegressor(hidden_layer_sizes=(16, 16), random_state=1, max_iter=300))
model.fit(x, y)
print(f"fit: R2 {model.score(x, y):.5f}")

onx = to_onnx(model, x[:1].astype(np.float32))
(HERE / "dispatch.onnx").write_bytes(onx.SerializeToString())

# The same network as plain JSON: the scaler goes into the first layer.
scaler, net = model[0], model[1]
layers = []
for k, (w, b) in enumerate(zip(net.coefs_, net.intercepts_)):
    w = w.T
    if k == 0:
        b = b - w @ (scaler.mean_ / scaler.scale_)
        w = w / scaler.scale_
    layers.append({"w": w.tolist(), "b": b.tolist(), "act": "relu" if k < len(net.coefs_) - 1 else "linear"})
(HERE / "dispatch.json").write_text(json.dumps({"layers": layers}) + "\n")
