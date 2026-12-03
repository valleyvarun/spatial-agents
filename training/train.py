# Trains the neural network on recorded games with PyTorch, on the graphics card when there is one: from a human's games it learns to press the key the human pressed (or none), learning more from high-scoring games; from the agent's own games it learns move by move, from what happened to the battery around each move, which moves to make again and which to avoid.
# Run "py training/train.py" (the Train model button on the site runs this same file).
import argparse
import csv
import json
import math
import os
import sys
from collections.abc import Sequence
from typing import NamedTuple

import torch
from PIL import Image

# The neural network's own files live in the neural-network folder, next to this training folder.
TRAINING = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(TRAINING), "neural-network"))

from nn import (
    CONFIG,
    HEARTBEAT,
    MOVES,
    VISION_HEIGHT,
    VISION_WIDTH,
    brightness,
    game_inputs,
    new_network,
)
from weights import WEIGHTS_FILE, load_weights, save_weights

# The recorded games: the data folder holds one folder per player (the games a human played, and the games the agent played), and in each of them every game-N folder in inputs has a matching game-N folder in outputs.
DATA = os.path.join(TRAINING, "data")
PLAYERS = ("human", "agent")
# The first game that is learned from unless a range says otherwise (game-0 is left out), set once in config.json.
FIRST_GAME = int(CONFIG["first_game"])
# The training runs on the graphics card (an NVIDIA one, through CUDA) when PyTorch can use it, otherwise on the processor.
DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")
# How many times the training goes through all the examples (for the agent's own games the number is set in config.json), how many examples the network is corrected on at a time, and how large each correction is.
PASSES = 100
AGENT_PASSES = int(CONFIG["agent_training"]["passes"])
BATCH = 256
LEARNING_RATE = 0.001
# How the corrections are smoothed (the Adam rule): the share kept of the running average of a weight's blame and of its swing at every correction, and a tiny number that stops a division by 0.
BLAME_KEPT = 0.9
SWING_KEPT = 0.999
TINY = 1e-8
# The best score a game can have in its results.json; a game's heartbeats count in proportion to its score.
BEST_SCORE = 100
# A lost game's last moves count as mistakes that led to the loss, and the network is taught not to make them: the last 2 seconds' worth, whatever the heartbeat (in a human's games; the agent's games are judged through their heartbeat scores).
BAD_SECONDS = 2
BAD_MOVES = round(BAD_SECONDS / HEARTBEAT)
# How a move of the agent is judged (set once in config.json): by the heartbeat scores of this many heartbeats before the move's own heartbeat, of that heartbeat, and of this many after it.
JUDGED_BEFORE = int(CONFIG["agent_training"]["heartbeats_before"])
JUDGED_AFTER = int(CONFIG["agent_training"]["heartbeats_after"])
# A game the agent played that scores this or more is a good game, and all its moves are moves to make (set once in config.json).
GOOD_SCORE = float(CONFIG["agent_training"]["good_score"])
# Whether a training on the agent's own games also goes through the games a human played (set once in config.json): those are good games to follow, and going through them again keeps what they taught from being forgotten.
WITH_HUMAN_GAMES = bool(CONFIG["agent_training"]["with_human_games"])


# One finished game as it was recorded: the brightness of the image seen at each heartbeat, the key recorded at each heartbeat and at the one after the last image (I for none), the battery level at each heartbeat, the score of each heartbeat and of the game's end (from its scores.csv; empty without one), the game's score (0 to 100), and whether it was lost.
class Recording(NamedTuple):
    vision: torch.Tensor
    keys: list[str]
    battery: torch.Tensor
    scores: list[float]
    score: float
    lost: bool


# One lesson: the heartbeat it is about (what the network was given then), whether the move made at that heartbeat is one to avoid instead of one to make, and how much the lesson counts (0 to 1).
class Lesson(NamedTuple):
    beat: int
    avoid: bool
    amount: float


# The training examples as tables with one row per example: what the network is given, the outputs to teach, which of those outputs count, and how much the example counts (0 to 1).
class Examples(NamedTuple):
    inputs: torch.Tensor
    wanted: torch.Tensor
    counted: torch.Tensor
    weight: torch.Tensor


# Adam, the rule that turns every weight's share of the blame into its correction: a weight follows the running average of its blame, in smaller steps the more that blame swings.
class Adam:
    # Starts with every running average at 0; `weights` are the network's weights and biases, `rate` is how large a correction is.
    def __init__(self, weights: list[torch.nn.Parameter], rate: float) -> None:
        self.weights = weights
        self.rate = rate
        self.corrections = 0
        self.blame = [torch.zeros_like(weight) for weight in weights]
        self.swing = [torch.zeros_like(weight) for weight in weights]

    # Correct every weight once, given each weight's share of the blame for how wrong the network just was.
    def correct(self, blames: Sequence[torch.Tensor]) -> None:
        self.corrections += 1
        # The running averages start at 0 and are too small during the first corrections; dividing by these two numbers makes up for that.
        blame_seen = 1 - BLAME_KEPT ** self.corrections
        swing_seen = math.sqrt(1 - SWING_KEPT ** self.corrections)
        with torch.no_grad():
            for weight, blame, average, swing in zip(self.weights, blames, self.blame, self.swing):
                average.mul_(BLAME_KEPT).add_(blame, alpha=1 - BLAME_KEPT)
                swing.mul_(SWING_KEPT).addcmul_(blame, blame, value=1 - SWING_KEPT)
                weight.addcdiv_(average, (swing.sqrt() / swing_seen).add_(TINY), value=-self.rate / blame_seen)


# A player's folder of game inputs (what was seen, the keys, the battery, the scores and the result of each game) and of game outputs (the copy of each finished game's keys).
def inputs_of(player: str) -> str:
    return os.path.join(DATA, player, "inputs")


def outputs_of(player: str) -> str:
    return os.path.join(DATA, player, "outputs")


# What percent of each move's heartbeats is learned from (the keys, and I for the heartbeats without a key press): the numbers given when the training is started, one per move in the order of MOVES (the Train model button passes on its sliders' values), or without them the shares set in config.json.
def shares_from(numbers: Sequence[str]) -> dict[str, float]:
    if numbers and len(numbers) != len(MOVES):
        raise ValueError(f"Give one share for each of {' '.join(MOVES)}, or none at all")
    shares = {move: float(numbers[index] if numbers else CONFIG["training_shares"][move]) for index, move in enumerate(MOVES)}
    if not all(0 <= share <= 100 for share in shares.values()):
        raise ValueError("A share is a percentage from 0 to 100")
    return shares


# Read a one-column CSV file: the values of its rows from the top, up to the first empty row.
def read_column(path: str) -> list[str]:
    values: list[str] = []
    with open(path, newline="", encoding="utf-8") as file:
        for row in csv.reader(file):
            if not row or not row[0]:
                break
            values.append(row[0])
    return values


# Read a PNG image as the red, green and blue values (0 to 255) of each of its pixels, row by row from the top left.
def read_image(path: str) -> torch.Tensor:
    with Image.open(path) as image:
        colours = image.convert("RGB")
    return torch.frombuffer(bytearray(colours.tobytes()), dtype=torch.uint8).reshape(colours.height, colours.width, 3)


# Read one of a player's recorded games, or nothing if it is not finished, has no score or cannot be learned from.
def read_recording(player: str, game: str) -> Recording | None:
    folder = os.path.join(inputs_of(player), game)
    files = [os.path.join(folder, "memory", "keys.csv"), os.path.join(folder, "battery.csv"), os.path.join(outputs_of(player), game, "keys.csv")]
    results = os.path.join(folder, "results.json")
    if not all(os.path.exists(file) for file in [*files, results]):
        return None
    keys, battery, targets = (read_column(file) for file in files)
    # The outputs keys are the copy made when the game ended; a game whose copy does not match its memory is skipped.
    if targets != keys[:len(targets)]:
        return None
    with open(results, encoding="utf-8") as file:
        result = json.load(file)
    score = result.get("score")
    if not isinstance(score, (int, float)):
        return None
    # A heartbeat can be learned from if its image, its battery level and the key recorded after it are all there.
    images = [os.path.join(folder, "vision", f"{beat:04d}.png") for beat in range(min(len(keys), len(battery), len(targets) - 1))]
    beats = next((beat for beat, image in enumerate(images) if not os.path.exists(image)), len(images))
    if beats == 0:
        return None
    colours = torch.stack([read_image(image) for image in images[:beats]])
    # A game recorded with another image size (before the size was changed) cannot be learned from.
    if colours.shape[1] != VISION_HEIGHT or colours.shape[2] != VISION_WIDTH:
        print(f"{game} is left out: its images do not have the {VISION_WIDTH} x {VISION_HEIGHT} pixels the network sees", flush=True)
        return None
    levels = torch.tensor([float(level) for level in battery[:beats]])
    # The heartbeat scores the capture server wrote when the game ended (it writes them for older games too, when it starts).
    scored = os.path.join(folder, "scores.csv")
    scores = [float(value) for value in read_column(scored)] if os.path.exists(scored) else []
    return Recording(brightness(colours.to(DEVICE)), targets[:beats + 1], levels, scores, float(score), result.get("win") is False)


# A player's finished games numbered from `first` to `last` (up to the newest if there is no `last`) that can be learned from; a folder that is not a game, or a game outside the range, is left out.
def read_games(player: str, first: int, last: int | None) -> list[Recording]:
    games: list[Recording] = []
    for game in sorted(os.listdir(inputs_of(player))) if os.path.isdir(inputs_of(player)) else []:
        number = game.removeprefix("game-")
        if not number.isdigit() or int(number) < first or (last is not None and int(number) > last):
            continue
        recording = read_recording(player, game)
        if recording is not None:
            games.append(recording)
    return games


# What a human's game teaches, heartbeat by heartbeat: every move is one to make, counting by the game's score (a quick win fully, a quick loss hardly at all); the last moves of a lost game led to the loss and count fully, as moves to avoid.
def human_lessons(recording: Recording) -> list[Lesson]:
    counts = min(recording.score / BEST_SCORE, 1.0)
    lessons: list[Lesson] = []
    for beat in range(len(recording.keys) - 1):
        if recording.lost and beat + 1 >= len(recording.keys) - BAD_MOVES:
            lessons.append(Lesson(beat, True, 1.0))
        elif counts > 0:
            lessons.append(Lesson(beat, False, counts))
    return lessons


# How a game the agent played judges each of its moves: the heartbeat scores around the move added up (those of the heartbeats before it, of its own heartbeat and of those after it); above 0 the move was good, below 0 it was bad, 0 is neither.
def judgements(recording: Recording) -> list[float]:
    return [sum(recording.scores[max(0, beat - JUDGED_BEFORE):beat + JUDGED_AFTER + 1]) for beat in range(len(recording.keys) - 1)]


# What a game the agent played teaches, heartbeat by heartbeat: a move judged good is one to make and a move judged bad one to avoid, counting by how strong its judgement is next to the strongest one; in a good game (a score of GOOD_SCORE or more) every move not judged bad counts at least by the game's score; a move that counts for nothing teaches nothing.
def agent_lessons(recording: Recording, judged: Sequence[float], strongest: float) -> list[Lesson]:
    lessons: list[Lesson] = []
    for beat, value in enumerate(judged):
        amount = abs(value) / strongest if strongest > 0 else 0.0
        if value >= 0 and recording.score >= GOOD_SCORE:
            amount = max(amount, min(recording.score / BEST_SCORE, 1.0))
        if amount > 0:
            lessons.append(Lesson(beat, value < 0, amount))
    return lessons


# Load a player's finished games numbered from `first` to `last` (up to the newest if there is no `last`) as training examples; of a human's heartbeats followed by each move (a key, or I for none), the share set for that move is learned from.
def load_examples(player: str, shares: dict[str, float], first: int, last: int | None) -> Examples:
    inputs: list[torch.Tensor] = []
    wanted: list[list[float]] = []
    counted: list[list[float]] = []
    weight: list[float] = []
    # What each game teaches, and whether the shares thin it out: a human's games by the human rule, thinned; the agent's games by the judgement of each move, where every lesson counts.
    played = read_games(player, first, last)
    taught: list[tuple[Recording, list[Lesson], bool]] = []
    if player == "agent":
        judged = [judgements(game) for game in played]
        strongest = max((abs(value) for values in judged for value in values), default=0.0)
        taught += [(game, agent_lessons(game, values, strongest), False) for game, values in zip(played, judged)]
        # A training on the agent's games also goes through every game a human played, from the first game on: those are good games to follow, and going through them again keeps what they taught from being forgotten.
        if played and WITH_HUMAN_GAMES:
            taught += [(game, human_lessons(game), True) for game in read_games("human", FIRST_GAME, None)]
    else:
        taught += [(game, human_lessons(game), True) for game in played]
    # How many heartbeats of each move have been met so far, counted across all the thinned games.
    met = {move: 0 for move in MOVES}
    for recording, lessons, thinned in taught:
        keys = recording.keys
        # The lessons to learn from: of a thinned game's lessons about each move, that move's share, spread evenly (a share of 25 takes every fourth).
        kept: list[Lesson] = []
        for lesson in lessons:
            key = keys[lesson.beat + 1]
            if thinned:
                met[key] += 1
                if math.floor(met[key] * shares[key] / 100) <= math.floor((met[key] - 1) * shares[key] / 100):
                    continue
            kept.append(lesson)
        if not kept:
            continue
        # Heartbeat k: what the network is given then; the move to learn is the key recorded next.
        inputs.append(game_inputs(recording.vision, keys[:-1], recording.battery)[[lesson.beat for lesson in kept]])
        for lesson in kept:
            move = MOVES.index(keys[lesson.beat + 1])
            # The outputs to teach: 1 for the move made and 0 for the others, all of them counted; for a move to avoid, 0 for that move, and only that output counted.
            wanted.append([0.0 if lesson.avoid else float(index == move) for index in range(len(MOVES))])
            counted.append([float(index == move) if lesson.avoid else 1.0 for index in range(len(MOVES))])
            weight.append(lesson.amount)
    if not wanted:
        return Examples(torch.empty(0), torch.empty(0), torch.empty(0), torch.empty(0))
    return Examples(torch.cat(inputs), torch.tensor(wanted, device=DEVICE), torch.tensor(counted, device=DEVICE), torch.tensor(weight, device=DEVICE))


# How wrong the network's output sums are on some examples (cross-entropy): 0 when every counted output equals its wanted value, larger the further off they are; each example counts by its weight.
def loss_of(sums: torch.Tensor, examples: Examples) -> torch.Tensor:
    wrong = torch.nn.functional.binary_cross_entropy_with_logits(sums, examples.wanted, reduction="none")
    return ((wrong * examples.counted).sum(1) * examples.weight).sum() / examples.weight.sum()


# Each example's move (its place in MOVES) and whether it is a move to avoid, read back from the tables: a move to avoid has only one counted output.
def moves_of(examples: Examples) -> tuple[torch.Tensor, torch.Tensor]:
    avoid = examples.counted.sum(1) == 1
    return torch.where(avoid, examples.counted.argmax(1), examples.wanted.argmax(1)), avoid


# The share of some examples the network gets right, each counted by its weight: right means deciding on the move a good example made, or on any other move than one to avoid.
def right_share(sums: torch.Tensor, examples: Examples) -> torch.Tensor:
    move, avoid = moves_of(examples)
    right = (sums.argmax(1) == move) != avoid
    return (right * examples.weight).sum() / examples.weight.sum()


# Train: go through all the examples several times, each time in a new shuffled order and one batch at a time, printing how far the training is.
def train(network: torch.nn.Sequential, examples: Examples, passes: int = PASSES, batch: int = BATCH, rate: float = LEARNING_RATE) -> None:
    weights = list(network.parameters())
    corrector = Adam(weights, rate)
    count = examples.inputs.shape[0]
    total = passes * math.ceil(count / batch)
    steps = 0
    for number in range(1, passes + 1):
        order = torch.randperm(count, device=examples.inputs.device)
        for start in range(0, count, batch):
            # One correction: run the network on a batch of examples, measure how wrong it is, work out every weight's share of the blame (the gradient), and correct the weights.
            some = Examples(*(table[order[start:start + batch]] for table in examples))
            sums: torch.Tensor = network(some.inputs)
            corrector.correct(torch.autograd.grad(loss_of(sums, some), weights))
            steps += 1
            # The site's progress bar follows these "progress N%" lines.
            if steps * 100 // total > (steps - 1) * 100 // total:
                print(f"progress {steps * 100 // total}%", flush=True)
        # After a pass, how wrong the network now is on all the examples and how often it decides right (printed for about twenty of the passes).
        if number % max(1, passes // 20) == 0 or number == passes:
            with torch.no_grad():
                sums = network(examples.inputs)
                print(f"pass {number}/{passes}: loss {loss_of(sums, examples).item():.4f}, right move {100 * right_share(sums, examples).item():.1f}%", flush=True)


# Run this file to train: load the recorded games, carry on from the weights stored in the neural-network folder so that what was learned before is kept, and save the improved weights there.
if __name__ == "__main__":
    # What the training is started with: the shares, with --games the first and last game to learn from, and with --player whose games they are (the Train model button passes on its sliders, its two number boxes and who is chosen); run by hand without them, config.json's shares and every game a human played from its first game on are used.
    asked = argparse.ArgumentParser()
    asked.add_argument("shares", nargs="*")
    asked.add_argument("--games", nargs=2, type=int)
    asked.add_argument("--player", choices=PLAYERS, default=PLAYERS[0])
    given = asked.parse_args()
    chosen = shares_from(given.shares)
    player = str(given.player)
    first, last = given.games if given.games else (FIRST_GAME, None)
    recorded = load_examples(player, chosen, first, last)
    if not recorded.inputs.shape[0]:
        sys.exit("Nothing to train on: no finished games in the range, or every share is 0")
    # The training adds to the stored weights (load_weights checks that they fit the network and says how to make new ones if not); only without a weights file does it start from new random ones.
    carried = os.path.exists(WEIGHTS_FILE)
    network = (load_weights() if carried else new_network()).to(DEVICE)
    made, avoided = moves_of(recorded)
    pressed = int((made != MOVES.index("I")).sum().item())
    where = torch.cuda.get_device_name(0) if DEVICE.type == "cuda" else "the processor (PyTorch cannot use a graphics card here)"
    passes = AGENT_PASSES if player == "agent" else PASSES
    whose = "the agent's games and the human's games" if player == "agent" and WITH_HUMAN_GAMES else f"the {player}'s games"
    print(f"training on {recorded.inputs.shape[0]} recorded heartbeats of {whose} ({pressed} with a key press, {recorded.inputs.shape[0] - pressed} without; {int(avoided.sum().item())} of them moves to avoid), games {first} to {'the newest' if last is None else last}, shares {' '.join(f'{move} {share:g}%' for move, share in chosen.items())}, {passes} passes on {where}, {'carrying on from the stored weights' if carried else 'starting from new random weights'}", flush=True)
    train(network, recorded, passes)
    save_weights(network)
    print(f"saved {WEIGHTS_FILE}", flush=True)
