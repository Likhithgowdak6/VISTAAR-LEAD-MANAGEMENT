# Mirrors ai-brain-service/Dockerfile deliberately: same base image, same layout, same uvicorn
# invocation. Two Python services on one box that are built and run differently is two things to
# learn instead of one.
#
# No libreoffice here - that image needs it for docx->pdf rendering and this one does not.
FROM python:3.11-slim

# Local audio processing for optional VoiceLink calls.
RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:20663dcac4d5cb783a579c54d98339344a688e4ec6e1b4a4b059fd1235454cc7 https://alphacephei.com/vosk/models/vosk-model-small-en-in-0.4.zip /tmp/vistaar-voice.zip
RUN python -m zipfile -e /tmp/vistaar-voice.zip /opt/vistaar-voice && rm /tmp/vistaar-voice.zip

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app

# BINDS LOOPBACK, NOT 0.0.0.0, and the two are only equivalent in a bridged container.
#
# This service runs with `network_mode: host` so that MONGODB_URI and REDIS_URL - written for
# the Node backend, which runs on the host under systemd and addresses localhost:27017 and
# localhost:6379 - mean the same thing here. That is what lets both backends share one set of
# connection strings with nothing duplicated and nothing to keep in sync.
#
# The consequence is that there is no Docker port mapping to confine this: the container shares
# the host's network namespace, so `--host 0.0.0.0` would publish the API on every interface
# the machine has. Binding 127.0.0.1 is what keeps it reachable only by Caddy, and it is the
# direct replacement for the `127.0.0.1:5002:5002` mapping a bridged service would have used.
#
# If `network_mode: host` is ever removed, this must become 0.0.0.0 or the container will
# accept no connections at all.
EXPOSE 5002
CMD ["uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "5002"]
