package compiler

import (
	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/transformers"
	"github.com/microsoft/TypeScript/tsc/internal/tscp/hooks"
)

// This file holds the bodies of tsc-p's emit-plugin hook points. emitter.go
// keeps only a one-line call to each, placed exactly where the old inline block
// sat, so the part of an upstream file that can conflict on a sync merge stays
// as small as possible and any adaptation to upstream API drift lands here.

// tscpTakeScriptDiagnostics is the hook called at the end of
// runScriptTransformers: it drains build-failing diagnostics recorded by plugin
// transformers for this file into the emit result.
func (e *emitter) tscpTakeScriptDiagnostics(sourceFile *ast.SourceFile) {
	for _, plugin := range hooks.PluginsFromHost(e.host) {
		if provider, ok := plugin.(hooks.FileDiagnosticsProvider); ok {
			for _, diagnostic := range provider.TakeDiagnostics(sourceFile.PathKey()) {
				e.emitterDiagnostics.Add(diagnostic)
			}
		}
	}
}

// tscpRunDeclarationPlugins is the hook called at the end of
// runDeclarationTransformers: the emit-plugin hook point for declaration
// output. Plugin transformers run after the declaration transformer has
// constructed the declaration AST and before the declaration printer writes the
// file, and build-failing plugin diagnostics are drained into the emit result.
//
// They go straight into emitterDiagnostics and deliberately NOT into the
// declaration transform's own diagnostics: upstream treats any of those as "this
// file's declarations could not be generated" and skips writing its .d.ts. A
// provider's finding can concern any file (graph hands a cycle to whichever call
// first observes it), so routing it there dropped an unrelated file's .d.ts at
// random. See TestPluginDiagnosticsFromTheDeclarationPassDoNotBlockDeclarationEmit.
func (e *emitter) tscpRunDeclarationPlugins(emitResolver printer.EmitResolver, sourceFile *ast.SourceFile) *ast.SourceFile {
	for _, plugin := range hooks.PluginsFromHost(e.host) {
		if pluginTransformer := plugin.DeclarationTransformer(emitResolver.EmitContext(), e.host); pluginTransformer != nil {
			sourceFile = pluginTransformer.TransformSourceFile(sourceFile)
		}
		if provider, ok := plugin.(hooks.FileDiagnosticsProvider); ok {
			for _, diagnostic := range provider.TakeDiagnostics(sourceFile.PathKey()) {
				e.emitterDiagnostics.Add(diagnostic)
			}
		}
	}
	return sourceFile
}

// tscpAppendScriptTransformers is the hook called from getScriptTransformers:
// the emit-plugin hook point for JavaScript output. Plugin transformers run
// after import elision and before module lowering, so one rewrite flows into
// both ESM and CommonJS output.
func tscpAppendScriptTransformers(tx []*transformers.Transformer, emitContext *printer.EmitContext, host printer.EmitHost) []*transformers.Transformer {
	for _, plugin := range hooks.PluginsFromHost(host) {
		if pluginTransformer := plugin.ScriptTransformer(emitContext, host); pluginTransformer != nil {
			tx = append(tx, pluginTransformer)
		}
	}
	return tx
}
