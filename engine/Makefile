# Durga chess engine
#
#   make              optimized engine            -> build/durga
#   make debug        -O1 -g, ASan + UBSan        -> build/durga-debug
#   make tsan         ThreadSanitizer build       -> build/durga-tsan
#   make test         perft + bench signature + UCI smoke tests
#   make bench        print the bench signature
#   make clean
#
#   ARCH=native (default) | x86-64-v3 | x86-64-v2 | x86-64   target CPU
#   EXE=path                                               output binary
#   EVALFILE=path          NNUE network to embed (default nets/default.nnue if it exists; EVALFILE= for none)
#   make nnue-train        build the network trainer -> build/nnue-train

CXX      ?= g++
ARCH     ?= native
EXE      ?= build/durga
CXXSTD   := -std=c++17
WARN     := -Wall -Wextra -Wno-unused-parameter -Wno-sign-compare
RELEASE  := -O3 -DNDEBUG -march=$(ARCH) -flto
# EVALFILE=path embeds an NNUE network in the binary (default: nets/default.nnue if present).
EVALFILE ?= $(wildcard nets/default.nnue)
ifneq ($(EVALFILE),)
DEFS     := -DDURGA_EVALFILE=\"$(abspath $(EVALFILE))\"
endif
SRCS     := $(addprefix src/,bitboard.cpp position.cpp movegen.cpp eval.cpp tt.cpp movepick.cpp nnue.cpp search.cpp datagen.cpp uci.cpp)
HEADERS  := $(wildcard src/*.h)

all: $(EXE)

$(EXE): $(SRCS) $(HEADERS)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXSTD) $(WARN) $(RELEASE) $(DEFS) -pthread -o $@ $(SRCS)

debug: $(SRCS) $(HEADERS)
	@mkdir -p build
	$(CXX) $(CXXSTD) $(WARN) -O1 -g -march=$(ARCH) -fno-omit-frame-pointer -fsanitize=address,undefined $(DEFS) -pthread -o build/durga-debug $(SRCS)

tsan: $(SRCS) $(HEADERS)
	@mkdir -p build
	$(CXX) $(CXXSTD) $(WARN) -O1 -g -march=$(ARCH) -fsanitize=thread $(DEFS) -pthread -o build/durga-tsan $(SRCS)

test: $(EXE)
	python3 tests/run_tests.py $(EXE)

bench: $(EXE)
	./$(EXE) bench

nnue-train:
	@mkdir -p build
	$(CXX) $(CXXSTD) -O3 -march=$(ARCH) -ffast-math -pthread -Wall -o build/nnue-train nnue/train.cpp

clean:
	rm -rf build

.PHONY: all debug tsan test bench clean nnue-train
