# Usage: make [ENGINE_DIR=/path/to/engine/cpp]
ENGINE_DIR ?= ../../../baseline/cpp
CXX ?= g++
CXXFLAGS ?= -std=c++17 -O2 -DNDEBUG -Wall -Wno-sign-compare -march=native -pthread
SRCS = perft_cli.cpp $(ENGINE_DIR)/bitboard.cpp $(ENGINE_DIR)/position.cpp $(ENGINE_DIR)/movegen.cpp $(wildcard $(ENGINE_DIR)/tt.cpp)
HDRS = $(wildcard $(ENGINE_DIR)/*.h)
OUT ?= perft_cli

$(OUT): $(SRCS) $(HDRS)
	$(CXX) $(CXXFLAGS) -I$(ENGINE_DIR) $(SRCS) -o $@

clean:
	rm -f perft_cli
.PHONY: clean
