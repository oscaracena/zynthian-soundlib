# Source me!

export PATH=${PATH}:$(pwd)
export PYTHONPATH=${PYTHONPATH}:$(pwd)/models/research/audioset/yamnet/
source venv/bin/activate

echo "Now, you can run 'sound-classifier.py' wherever you have a clips.json file"
