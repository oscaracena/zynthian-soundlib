#!/usr/bin/env python

import os
os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'

import json
import re
import time
from pathlib import Path
from argparse import ArgumentParser

import numpy as np
import resampy
import soundfile as sf

import ollama


PS1 = "::\033[1;32mENGINE\033[0m>"
PS2 = "::\033[1;34mBANK\033[0m>"
PS3 = "::\033[1;35mPRESET\033[0m>"
PS4 = "::\033[1;36mCLIP\033[0m>"
PSE = "::\033[1;31mSndClassifier\033[0m>"
PSW = "::\033[1;33mSndClassifier\033[0m>"

PROMPT_TEMPLATE = """
You are an expert in sound classification and synthesis.
You must produce a **valid JSON object only** (no explanations outside JSON)
with the structure:
{{
  "tags": [
    {{ "name": "<tag>", "confidence": <0.0-1.0>, "origin": "<yamnet|metadata|llm>" }}
  ]
}}

Rules:
- Input: yamnet tags and metadata (engine, bank, preset).
- If metadata suggests a type (e.g. 'FM Bass' → 'fm', 'Juno' → 'analog pad'),
  prioritize metadata for instrumental tags (origin: 'metadata').
- Normalize tags: lowercase, no dashes, no punctuation.
- Do not invent irrelevant tags. If uncertain, assign low confidence.
- Return between 1 and 8 relevant tags.
- Confidence: 0.0 (very unsure) to 1.0 (very sure).
- Respond with **JSON only**.

Examples:

# Example 1
yamnet_tags: ["Singing", "Music", "Choir"]
engine: "Serum"
bank: "Analog Lead Bank"
preset: "Bright Lead 01"
=> expected tags:
["lead", "bright", "saw", "synth"]

# Example 2
yamnet_tags: ["Bass guitar", "Low frequency"]
engine: "Massive"
bank: "Deep Bass"
preset: "Sub Bass"
=> expected tags:
["bass", "sub", "sine", "synth"]

# Example 3
yamnet_tags: ["Knocking", "Percussive", "Object"]
engine: "Kontakt"
bank: "Percussion"
preset: "Bongo Kit"
=> expected tags:
["percussion", "bongo", "acoustic", "drum"]

Now process this input. Respond with JSON only.

INPUT:
yamnet_tags: {yamnet_tags}
engine: "{engine}"
bank: "{bank}"
preset: "{preset}"
"""


class YamnetSoundClassifier:
    DISCARDED_TAGS = set([
        "musical instrument", "silence", "sound effect", "telephone bell ringing", 'percussion',
        'music', 'keyboard (musical)', "electronic music", "synthesizer", "sampler",
        "electronic dance music", "music for children", "soundtrack music", 'acoustic',
        'none', 'default', 'evening', 'oldie', 'television', 'sound', 'marching',
        'keyboard musical', 'inside small room', 'door', 'tuner', 'thwack', 'whip',
        'rustling leaves', 'arrow', 'chink clink', 'bang', 'fart', 'bb', 'jingle tinkle',
        'breaking', 'sigh', 'tuning fork', 'harmonic', 'ambient music', 'polyphonic',
        'meltdown', 'singing bowl', 'whip', 'airy', 'effects unit',
        'spectrum', 'warm', 'chirp tone', 'poly', 'jingle', 'hands', 'whack', 'electric',
        'brian', 'pickin', 'cacophony', 'basic', 'basss', 'string',
        'distortion', 'silly', 'engineadlplug ch10', 'bubble', 'clean', 'instrumental',
        'tunnel', 'ep', 'vehicle', 'road', 'phase', 'tools', 'burst', 'drumstick',
        'reverb', 'raunchy', 'air', 'dx', 'peavey', 'steam', 'bowed', 'polyphony',
        'distort', 'shofar', 'space', 'sidetone', 'wicked', 'chime', 'dreamy', 'electronic',
        'fuzzy', 'soft', 'rude', 'starfall', 'theme music', 'cutoff', 'dirty',
        'falldown', 'fall', 'tubular', 'casio', 'key', 'delicate', 'four', 'fun', 'octave',
        'organic', 'regal', 'seasick', 'steel', 'tight', 'rest', 'detune', 'magic',
        'highpass', 'church', 'fuller', 'oriental', 'busy', 'signal', 'radio', 'smack',
        'fat', 'vocal music', 'preset', 'mallet', 'orchestra', 'jazz',
        'decay', 'vintage', 'fretless', 'chorus', 'crystal', 'burstpop',
        'aircraft', 'step', 'eruption', 'thunderstorm', 'white', 'vroom', 'mouth',
        'rattle', 'snake', 'faucet', 'foreign', 'ghost', 'growl', 'brion', 'tone',
        'chinese', 'flanged', 'bassbubble', 'bubbles', 'bad', 'breathe', 'diamonds', 'dream',
        'warp', 'modulate', 'emergency', 'punch', 'shatter', 'hammer', 'coin dropping',
        'spray', 'crack', 'shuffling cards', 'scissors', 'slam', 'vocals', 'filter', 'mini moog',
        'jump', 'dtx', 'jupiter', 'rail transport', 'sustain', 'vco', "plucked", "obx", "breeze",
        "boing", "vocalic", "kvr", "ob", "obxd", "sfx", "vrc", "coa", "liquid", "dubstep",
        "high", "meat", "clav", "hiss", "techno", "acid", "strings", "electro", "chord",
        "org", "trap", "keyboard", "house", "resonance", "funk", "crash", "sci fi", "detuned",
        "singing", "rhythm", "muted", "new age", "unison", "leader", "trance music", "custom",
        "vst", "dance", "tango", "celestial", "gated",
    ])

    ALIASES = {
        "lead saw": "lead",
        "sawtooth": "saw",
        "sq": "square",
        "sine wave": "sine",
        "arp": "arpeggio",
        "pad sound": "pad",
        "bass synth": "bass",
        "perc": "percussion",
        "explosive": "explosion",

        # plurals / verb forms
        "whistles": "whistle",
        "whistling": "whistle",
        "hi-hat": "hi hat",
        "hihat": "hi hat",
        "808kick": "808 kick",
        "808_kick": "808 kick",

        # naming variants
        "sawtooth wave": "sawtooth",
        "sine wave": "sine",
        "square wave": "square",
        "lead synth": "lead",
        "synthlead": "lead",
        "sub": "sub bass",
        "subbass": "sub bass",
        "vocalist": "voice",
        "vox": "voice",
        "pad sound": "pad",
        "bass synth": "synth bass",
        "acoustic guitar (nylon)": "acoustic guitar",
        "acoustic guitar (steel)": "acoustic guitar",
        "guitar acoustic": "acoustic guitar",
        "guitar electric": "electric guitar",
        "metallic": "metal",
        "birds": "bird",
        'birdsong': "bird",
        "train whistle": "whistle",
        'wood block': "wood",
        'beep bleep': 'beep',
        'fire alarm': 'alarm',
        'doorbell': 'bell',
        'ding dong': 'bell',
        'drum synth': 'drum',
        'violin fiddle': 'violin',
        'car alarm': "alarm",
        'accordian': 'accordion',
        'brass lead': 'brass',
        'brass instrument': 'brass',
        'bagpipes': 'bagpipe',
        'whistler': 'whistle',
        "phone": "telephone",
        'octaves': 'octave',
        'wild animals': 'animal',
        'drumkit': 'drum',
        'clapping': 'clap',
        'snare drum': 'snare',
        'drum sound': 'drum',
        'church bell': 'bell',
        'pipes': 'pipe',
        'marimba xylophone': 'marimba',
        'puffpipes': 'pipe',
        'sax': "saxophone",
        'pink noise': 'noise',
        "train horn": 'horn',
        'police car siren': 'siren',
        'zimbalon': 'cimbalom',
        'handbell': 'bell',
        'drummachine': 'drum',
        'bass drum': 'drum',
        "drums": "drum",
        'xylo': "xylophone",
        'pipeorgan': 'organ',
        'pan': 'flute',
        'panflute': 'flute',
        'maltbell': 'bell',
        'templebell': 'bell',
        'bicycle bell': 'bell',
        "new age music": "new age",
        "timbale": "timbales",
        "noize": "noise",
    }

    WHITELIST_TAGS = set([
        # --- Synthesis / Electronic ---
        "synth", "analog", "digital", "fm", "wavetable", "granular",
        "additive", "subtractive", "modular", "lfo", "arp", "arpeggio",
        "pluck", "stab", "drone", "lead", "pad", "brass synth", "string synth",
        "choir synth", "bass synth", "sub bass", "synth bass", "saw", "sawtooth",
        "square", "sine", "triangle", "pulse", "noise", "bitcrush", "distorted",
        "resonant", "reso", "glide", "portamento", "vocoder", "talkbox",
        "glitch", "bit", "chip", "lofi", "lo-fi", "808", "808 kick", "synth fx",

        # --- Strings / Plucked ---
        "acoustic guitar", "electric guitar", "clean guitar", "distorted guitar",
        "bass", "double bass", "violin", "viola", "cello", "contrabass",
        "harp", "banjo", "mandolin", "sitar", "shamisen", "dulcimer", "erhu",
        'guitar', 'string pluck', 'bass guitar', 'celesta', 'ukulele', 'koto',
        'syamisen', 'cimbalom', 'mukkuri',

        # --- Wind / Brass / Small wind instruments ---
        "flute", "piccolo", "recorder", "clarinet", "oboe", "bassoon", "saxophone",
        "trumpet", "trombone", "french horn", "tuba", "pan flute", "harmonica",
        "ocarina", "kazoo", "whistle", "human whistle", 'foghorn', 'pipe',
        'wind instrument', 'steam whistle', 'shofar', 'tubular bells', 'brass',
        'bagpipe', 'mallethorn', 'shakuhachi', 'quena', "didgeridoo", 'guiro',


        # --- Percussion ---
        "drum", "kick", "snare", "clap", "hand clap", "hi hat", "hat", "cymbal",
        "tom", "conga", "bongo", "djembe", "timbales", "tabla", "tambourine",
        "shaker", "cowbell", "triangle", "woodblock", "claves", "castanets",
        "xylophone", "marimba", "vibraphone", "glockenspiel", "bells", "rimshot",
        "brushes", "pizzicato", "col legno", "slap bass", "slap", 'agogo',
        'percussive', 'bell', 'gong', 'timpani', 'maraca', 'carillon',
        'tambourin', 'flexatone', 'sleighbell', 'taiko', 'kalimba',

        # --- Keyboards ---
        "piano", "electric piano", "grand piano", "upright piano", "harpsichord",
        "clavinet", "organ", "electric organ", "pipe organ", "accordion",
        "melodica", 'pianola', 'dx7', 'rhodes', 'synclavier',

        # --- Voices / Vocal effects ---
        "voice", "male voice", "female voice", "choir", "vocal", "chant",
        "scream", "whisper", "vocal fry", "vibrato", "falsetto", "harmonics",

        # --- Ambient / FX / Field recordings ---
        "percussion", "hit", "impact", "rise", "sweep", "fx", "effect",
        "atmosphere", "ambient", "texture", "field recording", "rain",
        "wind", "ocean", "water", "fire", "animal", "footsteps",
        "noise", "buzz", "hum", "click", "pop", "knock", "metal", "wood",
        "glass", "plastic", "siren", "alarm", "beep", "dial tone", "telephone",
        "machine", "engine", "train", "car", "traffic", "crowd", "breath",
        "breathing", "mouth click", "lip smack", 'whack thwack', 'slap smack',
        'explosion', 'burst pop', 'plop', 'tick', 'clang', 'ding', 'ringtone',
        'whoosh', 'buzzer', 'gunshot', 'horn', 'ping', 'string bowed', 'honk',
        'sonar', 'reverberation', 'tap', 'wah', 'tremolo', 'echo', 'theremin',
        'helicopter', 'white noise', 'static', 'ambulance', 'moog', 'busy signal',
        'dial', 'flanger', 'bird', 'clock', 'shaver', 'toy', 'wobble', 'frog',
        'speech', 'thunder', 'cabasa', 'castanet', 'maracas', "vinyl", "reverse",
        "scratch", "robot", "tension", "terror",
    ])

    def __init__(self, args):
        self._args = args
        self.discarded_tags = self._load_discarded_tags()
        self._yamnet_init_classifier()

        # normalize some alias from Yamnet tags
        yamnet_label_alias = {
            "drum machine": "drum",
            "drum kit": "drum",
            'electronic tuner': 'tuner',
            "gunshot, gunfire": "gunshot",
            "vehicle horn, car horn, honking": "honk",
            "plucked string instrument": "string pluck",
            "wind instrument, woodwind instrument": "wind instrument",
            "accelerating, revving, vroom": "vroom",
            "bird vocalization, bird call, bird song": "bird",
            "motor vehicle (road)": "road",
            "civil defense siren": "siren",
            "electric shaver, electric razor": "shaver",
            "emergency vehicle": "emergency",
            "fire engine, fire truck (siren)": "siren",
            "jingle (music)": "jingle",
            "air horn, truck horn": "horn",
            "bowed string instrument": "string bowed",
            "bee, wasp, etc.": "bee, wasp",
            "mallet percussion": "mallet",
            "electric_guitar": "electric guitar",
            "rattle (instrument)": "rattle",
            "wind-instrument": "wind instrument",
            'whoosh swoosh swish': "whoosh"
        }
        for label, alias in yamnet_label_alias.items():
            self.ALIASES[self._normalize_tag(label, True)] = alias

    def run(self):
        clips_file = self._args.clips_file
        if not clips_file.exists():
            raise RuntimeError("The provided clips file does not exist!")

        with clips_file.open("r") as src:
            self._clips = json.load(src)

        self._total = self._clips.get("meta", {}).get("stats", {}).get("clips", "?")

        changes_counter = 1
        idx = 0
        for engine_n, engine in self._clips["clips"].items():
            if self._args.verbose:
                print(f"{PS1} Processing engine '{engine_n}':")
            for bank_n, bank in engine.items():
                if self._args.verbose:
                    print(f"{PS2} Working with bank {engine_n} > {bank_n}:")
                for preset_n, clip in bank.items():
                    idx += 1
                    if self._process_clip(engine_n, bank_n, preset_n, clip, idx):
                        changes_counter += 1
                    if changes_counter % 10 == 0:
                        self._save()
                        changes_counter = 1

        print(f"{PS1} Updated clips file written to: {self._args.output_file}")

    def _process_clip(self, engine, bank, preset, clip, idx):
        if clip.get("ai-tagged") is not None:
            tags = set(self._normalize_tag(t, True) for t in clip["tags"]
                if not t.startswith("engine:"))
            tags.discard(None)
            tags.add(f"engine:{engine}")
            retval = clip["tags"] != sorted(tags)
            clip["tags"] = sorted(tags)
            if self._args.verbose:
                print(f"{PSW} Skipping clips, already tagged")
            return retval

        yamnet_tags = self._get_yamnet_tags(clip)
        new_tags = self._get_llm_tags(engine, bank, preset, yamnet_tags)
        new_tags.add(f"engine:{engine}")

        print(f"{PS3} Preset {idx}/{self._total}: {engine} || {bank} || {preset}")
        print(f"- added tags: {new_tags}")
        clip["tags"] = sorted(new_tags)
        clip["ai-tagged"] = True

        # print("Wait a little so the LLM can rest")
        # time.sleep(1)
        return True

    def _normalize_tag(self, tag, only_norm=False):
        tag = tag.lower().strip()
        tag = re.sub(r"[_\-]+", " ", tag)
        tag = re.sub(r"[^a-z0-9\s]", "", tag)
        tag = re.sub(r"\s+", " ", tag)

        if only_norm:
            return tag

        tag = self.ALIASES.get(tag, tag)
        if tag in self.DISCARDED_TAGS:
            return None

        if tag not in self.WHITELIST_TAGS:
            print(f"{PSW} DISCARDED tag: '{tag}', ")
            if tag not in self.discarded_tags:
                self.discarded_tags[tag] = 0
            self.discarded_tags[tag] += 1
            self._save_discarded_tags()

            return None
        return tag

    def _get_yamnet_tags(self, clip):
        clip_path = clip.get("song")
        if clip_path is None:
            clip_path = clip.get("A")
        if clip_path is None:
            print(f"{PSE} ERROR: invalid clip information, missing 'song' or 'A' keys")
            return []

        try:
            return self._yamnet_classify_clip(Path(clip_path))
        except Exception as err:
            print(f"{PSE} ERROR: {err}")
            return []

    def _yamnet_init_classifier(self):
        model_dir = Path(yamnet_model.__file__).parent
        model_path = model_dir / 'yamnet.h5'
        class_map = model_dir / 'yamnet_class_map.csv'

        self._params = yamnet_params.Params()
        self._yamnet = yamnet_model.yamnet_frames_model(self._params)
        self._yamnet.load_weights(model_path)
        self._yamnet_classes = yamnet_model.class_names(class_map)

    def _yamnet_classify_clip(self, clip_path: Path):
        with clip_path.open("rb") as src:
            wav_data, samplerate = sf.read(src, dtype=np.int16)

        assert wav_data.dtype == np.int16, 'Bad clip type: %r' % wav_data.dtype
        waveform = wav_data / 32768.0  # Convert to [-1.0, +1.0]
        waveform = waveform.astype('float32')

        # Convert to mono and the sample rate expected by YAMNet.
        if len(waveform.shape) > 1:
            waveform = np.mean(waveform, axis=1)
        if samplerate != self._params.sample_rate:
            waveform = resampy.resample(waveform, samplerate, self._params.sample_rate)

        # Predict YAMNet classes.
        scores, embeddings, spectrogram = self._yamnet(waveform)
        # Scores is a matrix of (time_frames, num_classes) classifier scores.
        # Average them along time to get an overall classifier output for the clip.
        prediction = np.mean(scores, axis=0)
        # Report the highest-scoring classes and their scores.
        top5_i = np.argsort(prediction)[::-1][:5]
        tags = [self._yamnet_classes[i].lower() for i in top5_i]
        tags = set(self._normalize_tag(t) for t in tags)
        tags.discard(None)
        return list(tags)

    def _get_llm_tags(self, engine: str, bank: str, preset: str, yamnet_tags: list) -> set:
        client = ollama.Client()

        prompt = PROMPT_TEMPLATE.format(
            yamnet_tags=json.dumps(yamnet_tags),
            engine=engine or "",
            bank=bank or "",
            preset=preset or ""
        )

        while True:
            resp = client.generate(model=self._args.llm_model, prompt=prompt, format="json")
            model_text = resp.get("response", "")

            try:
                parsed = json.loads(model_text)
                break
            except Exception:
                print(f"{PSE} ERROR: Invalid JSON from LLM:\n{model_text}")
                print(f"{PSE} Retrying...")

        final_tags = set()
        for t in parsed.get("tags", []):
            name = self._normalize_tag(t.get("name", ""))
            if name:
                final_tags.add(name)

        return final_tags

    def _save(self):
        print(f"{PS1} Saving output...")
        with self._args.output_file.open("w") as dst:
            json.dump(self._clips, dst, indent=3)

    def _save_discarded_tags(self):
        with open("discarded.tags", "w") as dst:
            json.dump(self.discarded_tags, dst, indent=3, ensure_ascii=False, sort_keys=True)

    def _load_discarded_tags(self):
        if (file := Path("discarded.tags")).exists():
            with file.open("r") as src:
                return json.load(src)
        return {}


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("clips_file", default="clips.json", type=Path,
        help="JSON file with the clip collection")
    parser.add_argument("-o", "--output-file", type=Path, default="clips-updated.json",
        help="JSON file where the clips will be stored")
    parser.add_argument("-v", "--verbose", action="store_true",
        help="show more verbose output")
    parser.add_argument("-m", "--llm-model", default="qwen3:4b",
        help="LLM model to use for tagging")

    args = parser.parse_args()

    # loaded here to avoid delaying argument parsing
    print("loading...")
    import params as yamnet_params
    import yamnet as yamnet_model

    try:
        print("\n+++++")
        cls = YamnetSoundClassifier(args)
        cls.run()
    except KeyboardInterrupt:
        print("\nDiscarded tag collection:\n", "-" * 50)
        for tag, count in sorted(cls.discarded_tags.items(), key=lambda x: x[1], reverse=True):
            print(f" '{tag}', : {count}")
        print("-" * 50, "\nBye!")
