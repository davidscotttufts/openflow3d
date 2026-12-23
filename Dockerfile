# openflow3d in a container, for batch replications (openflow3d batch) and the
# other commands of the CLI that need no optional peer dependency (not usd,
# import-ifc or the OPC UA client). See docs/studio.md ("In a container").
#
#   docker build -t openflow3d .
#   docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/work:/work" openflow3d batch /work/jobs.json -o /work/results --parallel 4
#
# Stage 1 builds the library from this checkout and packs it as npm would
# publish it; stage 2 installs only that package, with no dev dependencies,
# and runs as the unprivileged "node" user. No secrets are needed or copied
# (.dockerignore keeps .env, .npmrc and keys out of the build).
# The base image is pinned by digest (node:24-slim); Dependabot keeps it current.

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build \
 && mkdir /pack \
 && npm pack --pack-destination /pack \
 && mv /pack/openflow3d-*.tgz /pack/openflow3d.tgz

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
LABEL org.opencontainers.image.title="openflow3d" \
      org.opencontainers.image.description="Deterministic 3D material-flow simulation: the openflow3d command line, for batch replications" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.source="https://github.com/davidscotttufts/openflow3d"
ENV NODE_ENV=production
WORKDIR /opt/openflow3d
COPY --from=build /pack/openflow3d.tgz /tmp/openflow3d.tgz
COPY --from=build /src/package-lock.json ./package-lock.json
RUN tar -xzf /tmp/openflow3d.tgz --strip-components=1 \
 && rm /tmp/openflow3d.tgz \
 && npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force \
 && mkdir /work \
 && chown node:node /work
USER node
WORKDIR /work
ENTRYPOINT ["node", "/opt/openflow3d/bin/openflow3d.mjs"]
CMD ["--help"]
