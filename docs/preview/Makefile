# 中文注释：Makefile（无扩展名，按文件名判定为文本）
CARGO := cargo
PORT ?= 8000

.PHONY: run build test

build:
	$(CARGO) build --release --locked

run:
	./target/release/mirador run docs --root docs --port $(PORT)

test:
	bash tests/run-all.sh
