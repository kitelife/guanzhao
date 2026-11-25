package symbols

import (
	"testing"
)

func TestExtractSymbolsTypeScript(t *testing.T) {
	text := `import fs from "node:fs";

/** Adds numbers. */
export function add(a: number, b: number): number {
  return a + b;
}

export class Greeter implements Greeting {
  name: string;
  greet(who: string) {
    return ` + "`hi ${who}`" + `;
  }
}
`
	symbols := ExtractSymbols("src/a.ts", text, "typescript")
	if len(symbols) != 2 {
		t.Fatalf("want 2 top symbols, got %d (%+v)", len(symbols), symbols)
	}
	if symbols[0].Kind != "function" || symbols[0].Name != "add" {
		t.Fatalf("unexpected first symbol: %+v", symbols[0])
	}
	if symbols[0].FullRange.Start.Line != 2 {
		t.Fatalf("doc comment should join the function: %+v", symbols[0].FullRange)
	}
	class := symbols[1]
	if class.Kind != "class" || class.Name != "Greeter" {
		t.Fatalf("unexpected class: %+v", class)
	}
	if len(class.Children) != 1 || class.Children[0].Kind != "method" || class.Children[0].Name != "greet" {
		t.Fatalf("methods under a class should nest: %+v", class.Children)
	}
}

func TestExtractSymbolsPython(t *testing.T) {
	text := `class Parser:
    def __init__(self):
        self.x = 1

    def parse(self, text):
        return text


def helper():
    return 1
`
	symbols := ExtractSymbols("p.py", text, "python")
	if len(symbols) != 2 {
		t.Fatalf("want class + helper, got %+v", symbols)
	}
	if symbols[0].Kind != "class" || len(symbols[0].Children) != 2 {
		t.Fatalf("unexpected python class: %+v", symbols[0])
	}
	if symbols[0].Children[1].Kind != "method" {
		t.Fatalf("def inside class must be a method: %+v", symbols[0].Children[1])
	}
	if symbols[1].Name != "helper" {
		t.Fatalf("unexpected function: %+v", symbols[1])
	}
}

func TestExtractSymbolsGo(t *testing.T) {
	text := `package main

type Store struct {
	Name string
}

type Reader interface {
	Read() error
}

func (s *Store) Save() error {
	return nil
}
`
	symbols := ExtractSymbols("main.go", text, "go")
	if len(symbols) != 3 {
		t.Fatalf("want 3 symbols, got %+v", symbols)
	}
	if symbols[0].Kind != "struct" || symbols[1].Kind != "interface" {
		t.Fatalf("unexpected kinds: %+v", symbols)
	}
	if symbols[2].Name != "Save" {
		t.Fatalf("unexpected method: %+v", symbols[2])
	}
}
