# The neural network, written with PyTorch: what it is given at every heartbeat of a game, and how it scores each of the 8 moves from that.
# The game runs the same network in the browser (nn.js, next to this file): a change made here has to be made there too.
import json
import math
from collections.abc import Sequence
from pathlib import Path

import torch

# The settings shared with the game: config.json at the top of the project, which the game reads too.
CONFIG = json.loads((Path(__file__).resolve().parent.parent / "config.json").read_text(encoding="utf-8"))
# The heartbeat, in seconds between two runs of the network.
HEARTBEAT = float(CONFIG["heartbeat"])
# Vision input: the image the agent sees now, one brightness value per pixel (0 is black, 100 is white), row by row from the top left.
VISION_WIDTH = int(CONFIG["vision"]["width"])
VISION_HEIGHT = int(CONFIG["vision"]["height"])
VISION_INPUTS = VISION_WIDTH * VISION_HEIGHT
# Short-term memory input (visual): the images seen at the heartbeats just before this one, oldest first, each as a smaller copy; black where there is no earlier image yet.
SHORT_TERM_IMAGES = int(CONFIG["short_term_memory"]["images"])
SHORT_TERM_WIDTH = int(CONFIG["short_term_memory"]["width"])
SHORT_TERM_HEIGHT = int(CONFIG["short_term_memory"]["height"])
SHORT_TERM_INPUTS = SHORT_TERM_IMAGES * SHORT_TERM_WIDTH * SHORT_TERM_HEIGHT
# Key memory input (visual): smaller copies of the first images of the game that showed the beacon, in the order they were seen; once it is full it never changes, and it is black where nothing is kept yet.
KEY_MEMORY_IMAGES = int(CONFIG["key_memory"]["images"])
KEY_MEMORY_WIDTH = int(CONFIG["key_memory"]["width"])
KEY_MEMORY_HEIGHT = int(CONFIG["key_memory"]["height"])
KEY_MEMORY_INPUTS = KEY_MEMORY_IMAGES * KEY_MEMORY_WIDTH * KEY_MEMORY_HEIGHT
# An image shows the beacon when, in this many of its top rows, at least this many pixels are at least this bright.
BEACON_ROWS = int(CONFIG["key_memory"]["beacon"]["rows"])
BEACON_PIXELS = int(CONFIG["key_memory"]["beacon"]["pixels"])
BEACON_BRIGHTNESS = float(CONFIG["key_memory"]["beacon"]["brightness"])
# A smaller copy is made by averaging blocks of pixels, so the vision size has to be a whole multiple of both smaller sizes.
if any(VISION_WIDTH % width or VISION_HEIGHT % height for width, height in ((SHORT_TERM_WIDTH, SHORT_TERM_HEIGHT), (KEY_MEMORY_WIDTH, KEY_MEMORY_HEIGHT))):
    raise ValueError("config.json: the vision size has to be a whole multiple of the short-term memory size and of the key memory size")
# Movement memory input: the keys pressed so far in the game, one place per key press in the order they were pressed (a heartbeat without a key press, I, is not remembered); each place holds its key's code, or 0 while it is not used yet.
MOVEMENT_INPUTS = 360
MOVEMENT_CODES: dict[str, int] = {"S": 1, "A": 2, "<": 3, "0": 4, ">": 5, "D": 6, "W": 7}
# The 8 outputs in the diagram's order: forward, lane right, turn right, stand still, turn left, lane left, back, and inertia (press nothing and carry on as before).
MOVES: list[str] = ["W", "D", ">", "0", "<", "A", "S", "I"]
# Nodes per layer: the inputs (vision, short-term memory, key memory, movement memory, battery and time), four hidden layers of 64, then one output per move.
INPUT_COUNT = VISION_INPUTS + SHORT_TERM_INPUTS + KEY_MEMORY_INPUTS + MOVEMENT_INPUTS + 2
LAYER_SIZES: list[int] = [INPUT_COUNT, 64, 64, 64, 64, len(MOVES)]
# The largest value each kind of input can take; dividing by it brings every input into the range 0 to 1.
VISION_MAX = 100
MOVEMENT_MAX = 7
BATTERY_MAX = 100
TIME_MAX = MOVEMENT_INPUTS * HEARTBEAT
# How much red, green and blue count towards a pixel's brightness (the usual greyscale weights).
RED, GREEN, BLUE = 0.299, 0.587, 0.114


# The brightness of every pixel of some images, from 0 (black) to 100 (white): a weighted mix of the pixel's red, green and blue (each from 0 to 255).
def brightness(images: torch.Tensor) -> torch.Tensor:
    colours = images.float()
    return (RED * colours[..., 0] + GREEN * colours[..., 1] + BLUE * colours[..., 2]) * (VISION_MAX / 255)


# Smaller copies of some images, of the given size: each pixel of a copy is the average of the block of pixels it covers.
def shrink(vision: torch.Tensor, width: int, height: int) -> torch.Tensor:
    return torch.nn.functional.avg_pool2d(vision.unsqueeze(1), (VISION_HEIGHT // height, VISION_WIDTH // width)).squeeze(1)


# Which of some images show the beacon: those where enough of the pixels in the top rows are white enough.
def shows_beacon(vision: torch.Tensor) -> torch.Tensor:
    return (vision[:, :BEACON_ROWS] >= BEACON_BRIGHTNESS).flatten(1).sum(1) >= BEACON_PIXELS


# What the network is given at every heartbeat of one game: one row of inputs per heartbeat, in the diagram's order (vision, short-term memory, key memory, movement memory, battery, time), each scaled into the range 0 to 1.
# `vision` is the brightness of the image seen at each heartbeat, `keys` the key recorded at each heartbeat (I for none) and `battery` the battery level at each heartbeat (0 to 100).
def game_inputs(vision: torch.Tensor, keys: Sequence[str], battery: torch.Tensor) -> torch.Tensor:
    beats = vision.shape[0]
    # Short-term memory: at heartbeat k, smaller copies of the images of the heartbeats just before k, oldest first (black in front while there are too few).
    small = shrink(vision, SHORT_TERM_WIDTH, SHORT_TERM_HEIGHT).flatten(1)
    earlier = torch.cat([small.new_zeros(SHORT_TERM_IMAGES, small.shape[1]), small])
    short_term = earlier.unfold(0, SHORT_TERM_IMAGES, 1)[:beats].permute(0, 2, 1).flatten(1)
    # Key memory: the first images of the game that show the beacon, each kept from the heartbeat after it was seen until the end of the game.
    key_small = shrink(vision, KEY_MEMORY_WIDTH, KEY_MEMORY_HEIGHT).flatten(1)
    key_memory = key_small.new_zeros(beats, KEY_MEMORY_IMAGES, key_small.shape[1])
    kept = [int(beat) for beat in torch.nonzero(shows_beacon(vision)).flatten()[:KEY_MEMORY_IMAGES]]
    for place, beat in enumerate(kept):
        key_memory[beat + 1:, place] = key_small[beat]
    # Movement memory: at heartbeat k, the codes of the keys pressed at heartbeats 1 to k in the order they were pressed (the latest ones if there are too many), then 0 for the places not used yet; the I rows leave no trace.
    pressed: list[float] = []
    movement = torch.zeros(beats, MOVEMENT_INPUTS)
    for beat in range(1, beats):
        if keys[beat] != "I":
            pressed.append(float(MOVEMENT_CODES[keys[beat]]))
        recent = pressed[-MOVEMENT_INPUTS:]
        movement[beat, :len(recent)] = torch.tensor(recent)
    # Time: the seconds since the game started, which is one heartbeat more at every row.
    time = torch.arange(beats, dtype=torch.float32, device=vision.device) * HEARTBEAT
    return torch.cat([
        vision.flatten(1) / VISION_MAX,
        short_term / VISION_MAX,
        key_memory.flatten(1) / VISION_MAX,
        movement.to(vision.device) / MOVEMENT_MAX,
        (battery.to(vision.device) / BATTERY_MAX).unsqueeze(1),
        (time / TIME_MAX).unsqueeze(1),
    ], dim=1)


# A new untrained network: four hidden layers, each followed by ReLU (a negative sum becomes 0), then the output layer; small random weights scaled to how many inputs each node has, and every bias at 0.
def new_network() -> torch.nn.Sequential:
    parts: list[torch.nn.Module] = []
    for index in range(1, len(LAYER_SIZES)):
        last = index == len(LAYER_SIZES) - 1
        layer = torch.nn.Linear(LAYER_SIZES[index - 1], LAYER_SIZES[index])
        # ReLU layers use a spread of sqrt(2 / inputs); the sigmoid output layer uses sqrt(1 / inputs).
        torch.nn.init.normal_(layer.weight, 0.0, math.sqrt((1 if last else 2) / LAYER_SIZES[index - 1]))
        torch.nn.init.zeros_(layer.bias)
        parts.append(layer)
        if not last:
            parts.append(torch.nn.ReLU())
    return torch.nn.Sequential(*parts)


# The network's 8 outputs for some rows of inputs, in the order of MOVES: the sigmoid squashes each sum of the output layer into the range 0 to 1.
def outputs_of(network: torch.nn.Sequential, inputs: torch.Tensor) -> torch.Tensor:
    sums: torch.Tensor = network(inputs)
    return torch.sigmoid(sums)


# The move the network decides on for each row of outputs: the one with the highest output.
def decide(outputs: torch.Tensor) -> list[str]:
    return [MOVES[int(index)] for index in outputs.argmax(1).cpu()]
