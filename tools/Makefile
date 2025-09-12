SHELL = /bin/bash


all:

setup-env:
	python3.12 -m venv venv
	source venv/bin/activate; \
	pip install --upgrade pip wheel; \
	pip install -r requirements.txt

	git clone https://github.com/tensorflow/models.git
	cd models/research/audioset/yamnet; \
	curl -O https://storage.googleapis.com/audioset/yamnet.h5
