// Regression test: a diagnostic returned by a plugin's TakeDiagnostics during a
// file's DECLARATION pass must be reported, but must never stop that file's
// .d.ts from being written.
//
// Upstream treats any diagnostic produced by the declaration transform as "this
// file's declarations could not be generated" and skips the .d.ts (and marks the
// emit skipped). A FileDiagnosticsProvider's finding is not that: graph, for one,
// evaluates the whole module graph and hands a finding about ANY file to
// whichever TakeDiagnostics call first observes it, so routing the result of the
// declaration-pass call into the declaration diagnostics silently dropped the
// .d.ts of an unrelated file, depending on goroutine timing.

package tscp_test

import (
	"context"
	"sync"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/bundled"
	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/diagnostics"
	"github.com/microsoft/TypeScript/tsc/internal/printer"
	"github.com/microsoft/TypeScript/tsc/internal/transformers"
	"github.com/microsoft/TypeScript/tsc/internal/tscp/hooks"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
	"gotest.tools/v3/assert"
)

// lateDiagnosticPlugin returns one warning on the SECOND TakeDiagnostics call
// for a path. The first call is always the file's script pass, so the second is
// its declaration pass: exactly what happens when another file's transform
// finishes between this file's two passes.
type lateDiagnosticPlugin struct {
	mu    sync.Mutex
	calls map[tspath.PathKey]int
}

func (p *lateDiagnosticPlugin) Name() string { return "test-late-diagnostic-plugin" }

func (p *lateDiagnosticPlugin) ScriptTransformer(*printer.EmitContext, printer.EmitHost) *transformers.Transformer {
	return nil
}

func (p *lateDiagnosticPlugin) DeclarationTransformer(*printer.EmitContext, printer.EmitHost) *transformers.Transformer {
	return nil
}

func (p *lateDiagnosticPlugin) TakeDiagnostics(path tspath.PathKey) []*ast.Diagnostic {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls[path]++
	if p.calls[path] == 2 {
		return []*ast.Diagnostic{ast.NewCompilerDiagnostic(diagnostics.Tscp_path_0, "a finding that arrived after the script pass")}
	}
	return nil
}

var (
	_ hooks.EmitPlugin              = (*lateDiagnosticPlugin)(nil)
	_ hooks.FileDiagnosticsProvider = (*lateDiagnosticPlugin)(nil)
)

func TestPluginDiagnosticsFromTheDeclarationPassDoNotBlockDeclarationEmit(t *testing.T) {
	t.Parallel()
	if !bundled.Embedded {
		t.Skip("bundled files are not embedded")
	}

	files := map[string]string{
		"/src/a.ts": "export const a = 1;\n",
		"/src/b.ts": "export const b = 2;\n",
	}
	options := baseOptions()
	options.Module = core.ModuleKindESNext

	fs := bundled.WrapFS(vfstest.FromMap(files, tspath.CaseSensitive))
	var host compiler.CompilerHost = compiler.NewCompilerHost(fs, bundled.LibPath(), nil, nil, nil)
	host = &pluginCompilerHost{CompilerHost: host, plugins: []hooks.EmitPlugin{&lateDiagnosticPlugin{calls: map[tspath.PathKey]int{}}}}

	program, err := compiler.NewProgram(context.Background(), compiler.ProgramOptions{
		ProgramConfig: compiler.ProgramConfig{Config: tsoptions.NewParsedCommandLine(options,
			[]tspath.RootedFilePath{"/src/a.ts", "/src/b.ts"}, nil, "/src", fs.CaseSensitivity())},
		ProgramHosts: compiler.ProgramHosts{Host: host},
	})
	assert.NilError(t, err)

	var mu sync.Mutex
	outputs := map[string]string{}
	result := program.Emit(context.Background(), compiler.EmitOptions{
		WriteFile: func(fileName tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
			mu.Lock()
			outputs[string(fileName)] = text
			mu.Unlock()
			return nil
		},
	})

	for _, name := range []string{"/out/a.js", "/out/b.js", "/out/a.d.ts", "/out/b.d.ts"} {
		_, written := outputs[name]
		assert.Assert(t, written, "%s was not written; a plugin diagnostic must not stop declaration emit", name)
	}
	assert.Assert(t, !result.EmitSkipped, "a plugin diagnostic must not mark the emit as skipped")

	// Reported, not swallowed: one warning per file, still a warning.
	assert.Equal(t, len(result.Diagnostics), 2, "diagnostics: %v", result.Diagnostics)
	for _, d := range result.Diagnostics {
		assert.Equal(t, d.Category(), diagnostics.CategoryWarning)
	}
}
