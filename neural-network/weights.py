# Stores the network's weights: makes new random ones, saves them to weights.json (the file the game reads) and loads them back.
import json
import os
import sys

import torch
from nn import LAYER_SIZES, new_network

# The file that holds the weights, next to this script.
WEIGHTS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "weights.json")


# The parts of the network that hold weights (its layers; the ReLU steps between them hold none), in order.
def layers_of(network: torch.nn.Sequential) -> list[torch.nn.Linear]:
    return [part for part in network if isinstance(part, torch.nn.Linear)]


# Save the weights as JSON, rounded to six decimals: each layer has its biases, then one line of incoming weights per node.
def save_weights(network: torch.nn.Sequential, path: str = WEIGHTS_FILE) -> None:
    blocks: list[str] = []
    for layer in layers_of(network):
        biases: list[float] = layer.bias.detach().double().round(decimals=6).cpu().numpy().tolist()
        weights: list[list[float]] = layer.weight.detach().double().round(decimals=6).cpu().numpy().tolist()
        rows = ",\n".join("        " + json.dumps(row) for row in weights)
        blocks.append('    {\n      "biases": ' + json.dumps(biases) + ',\n      "weights": [\n' + rows + "\n      ]\n    }")
    text = '{\n  "layer_sizes": ' + json.dumps(LAYER_SIZES) + ',\n  "layers": [\n' + ",\n".join(blocks) + "\n  ]\n}\n"
    with open(path, "w", encoding="utf-8") as file:
        file.write(text)


# Load the weights back into a network, after checking that they fit its layers (they do not after its inputs or outputs were changed).
def load_weights(path: str = WEIGHTS_FILE) -> torch.nn.Sequential:
    if not os.path.exists(path):
        raise FileNotFoundError(f"No weights file at {path}. Run weights.py to create one.")
    with open(path, encoding="utf-8") as file:
        stored = json.load(file)["layers"]
    sizes = [len(stored[0]["weights"][0])] + [len(layer["biases"]) for layer in stored]
    if sizes != LAYER_SIZES:
        raise ValueError(f'The weights are for layers {sizes}, but the network has layers {LAYER_SIZES}; "py neural-network/weights.py --reset" makes new ones')
    network = new_network()
    with torch.no_grad():
        for layer, numbers in zip(layers_of(network), stored):
            layer.weight.copy_(torch.tensor(numbers["weights"]))
            layer.bias.copy_(torch.tensor(numbers["biases"]))
    return network


# Run this file to create weights.json with new random weights; add --reset to replace an existing file.
if __name__ == "__main__":
    if os.path.exists(WEIGHTS_FILE) and "--reset" not in sys.argv:
        print(f"{WEIGHTS_FILE} already exists. Add --reset to replace it with new random weights.")
    else:
        save_weights(new_network())
        print(f"Saved new random weights for layers {LAYER_SIZES} to {WEIGHTS_FILE}")
