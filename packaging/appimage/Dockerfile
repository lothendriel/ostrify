# Build environment for the Ostrify AppImage.
#
# Ubuntu 22.04 is used on purpose: the AppImage links against the system C
# library of the system it was built on, so building on an older distribution
# keeps the AppImage runnable on older distributions too.
FROM docker.io/library/ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libwebkit2gtk-4.1-dev \
        build-essential \
        ca-certificates \
        curl \
        wget \
        file \
        libxdo-dev \
        libssl-dev \
        libayatana-appindicator3-dev \
        librsvg2-dev \
        pkg-config \
    && rm -rf /var/lib/apt/lists/*
