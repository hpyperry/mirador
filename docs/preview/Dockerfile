# 中文注释：Dockerfile
FROM rust:1.96-slim AS builder
ENV LANG=C.UTF-8
WORKDIR /app
COPY . .
RUN cargo build --release --locked

FROM debian:bookworm-slim
COPY --from=builder /app/target/release/mirador /usr/local/bin/mirador
EXPOSE 8000
CMD ["mirador", "run", "docs", "--root", "/docs", "--host", "0.0.0.0"]
