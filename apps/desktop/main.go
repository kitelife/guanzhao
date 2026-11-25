package main

import (
	"log"
	"os"

	"github.com/egoist/mygo"

	"guanzhao/desktop/internal/app"
)

func main() {
	// `mcp` subcommand: run as a stdio MCP server, used by pi's read-only tool bridge.
	if len(os.Args) > 1 && os.Args[1] == "mcp" {
		app.RunMCP()
		return
	}

	a := app.New()
	for _, bindable := range a.Bindables() {
		mygo.BindAs(bindable.Name, bindable.Service)
	}
	mygo.App.WhenReady(a.Start)
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
