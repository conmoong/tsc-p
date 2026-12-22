package compiler

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/module"
	tscpdefaults "github.com/microsoft/TypeScript/tsc/internal/tscp/defaults"
	"github.com/microsoft/TypeScript/tsc/internal/tscp/hooks"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// This file holds tsc-p's additions to emitHost. They live here rather than in
// emitHost.go so that upstream file stays byte-identical to upstream's and can
// never conflict on a sync merge. A new file inside an upstream package is
// always allowed (see AGENTS.md).

// TSCPEmitPlugins is a tsc-p modification: it forwards optional emit
// plugins from the program's compiler host to the emit pipeline (see
// internal/tscp/hooks). When the compiler host provides none (including
// every upstream host), plugins configured in the project's tsconfig
// (compilerOptions.plugins) apply; with nothing configured there either,
// emit behaves exactly as upstream.
func (host *emitHost) TSCPEmitPlugins() []hooks.EmitPlugin {
	if plugins := hooks.PluginsFromHost(host.program.Host()); plugins != nil {
		return plugins
	}
	commandLine := host.program.CommandLine()
	configDir := string(host.program.GetCurrentDirectory())
	configPath := ""
	if commandLine.ConfigFile != nil {
		configPath = string(commandLine.ConfigFile.SourceFile.FileName())
		configDir = tspath.GetDirectoryPath(configPath)
	}
	return tscpdefaults.EmitPlugins(commandLine.Raw, configDir, configPath)
}

// GetResolvedModule is a tsc-p modification: it forwards the program's
// resolution-cache lookup by specifier text and mode, used by emit plugins
// for synthesised nodes whose parent chains cannot support the usual
// per-usage mode computation.
func (host *emitHost) GetResolvedModule(file ast.HasFileName, moduleReference string, mode core.ResolutionMode) *module.ResolvedModule {
	return host.program.GetResolvedModule(file, moduleReference, mode)
}
