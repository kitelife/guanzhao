package main

import (
	"dev.guanzhao.app/desktop/internal/mcpserver"
	"log"
	"os"

	"github.com/egoist/mygo"

	"dev.guanzhao.app/desktop/internal/app"
)

func main() {
	// `mcp` subcommand: run as a stdio MCP server, used by pi's read-only tool bridge.
	if len(os.Args) > 1 && os.Args[1] == "mcp" {
		mcpserver.Run()
		return
	}

	app.InitPathEnv()
	a := app.New()
	for _, bindable := range a.Bindables() {
		mygo.BindAs(bindable.Name, bindable.Service)
	}
	mygo.App.WhenReady(a.Start)
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
