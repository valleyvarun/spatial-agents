# Quick check of the neural network: runs it on the heartbeats of a short made-up game and prints what it decides at each.
import time as clock

import torch
from nn import (
    HEARTBEAT,
    LAYER_SIZES,
    MOVES,
    VISION_HEIGHT,
    VISION_WIDTH,
    decide,
    game_inputs,
    outputs_of,
)
from weights import load_weights

# Load the stored weights once; the network is then ready to run on every heartbeat.
network = load_weights()
print("Layers:", " -> ".join(str(size) for size in LAYER_SIZES))

# A made-up game of three heartbeats: a dark image with a white band down the middle (a sixteenth of its width, bright enough to count as the beacon), a battery that drains, and no key pressed.
beats = 3
vision = torch.full((beats, VISION_HEIGHT, VISION_WIDTH), 10.0)
vision[:, :, VISION_WIDTH // 2 - VISION_WIDTH // 32:VISION_WIDTH // 2 + VISION_WIDTH // 32] = 100.0
battery = torch.tensor([100.0 - beat for beat in range(beats)])
inputs = game_inputs(vision, ["I"] * beats, battery)

# Run the network on all the heartbeats at once (without keeping what a training would need), then print each heartbeat's 8 outputs and the move with the highest one.
started = clock.perf_counter()
with torch.no_grad():
    outputs = outputs_of(network, inputs)
took = (clock.perf_counter() - started) * 1000
for beat, (row, move) in enumerate(zip(outputs, decide(outputs))):
    scores = "  ".join(f"{name}={float(value):.3f}" for name, value in zip(MOVES, row))
    print(f"time {beat * HEARTBEAT:4.1f}s  battery {battery[beat].item():5.1f}%  outputs: {scores}  ->  move {move}")
print(f"{beats} heartbeats took {took:.1f} ms")
