# syntax=docker/dockerfile:1
FROM node:22-slim

# The optional "ca" secret lets the build work behind a TLS-inspecting proxy.
RUN --mount=type=secret,id=ca \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
  npm install --global pnpm@10.28.0

RUN mkdir /workspace && chown node:node /workspace
USER node
WORKDIR /workspace
