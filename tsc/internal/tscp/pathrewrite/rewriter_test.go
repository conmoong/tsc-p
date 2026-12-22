package pathrewrite

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"gotest.tools/v3/assert"
)

func TestOutputExtension(t *testing.T) {
	t.Parallel()

	expected := map[string]string{
		// TypeScript implementations and declarations emit as .js.
		tspath.ExtensionTs:  ".js",
		tspath.ExtensionTsx: ".js",
		tspath.ExtensionDts: ".js",
		// ESM/CJS variants keep their module-format-specific extension.
		tspath.ExtensionMts:  ".mjs",
		tspath.ExtensionDmts: ".mjs",
		tspath.ExtensionCts:  ".cjs",
		tspath.ExtensionDcts: ".cjs",
		// Already-JavaScript sources pass through under their emitted name.
		tspath.ExtensionJs:  ".js",
		tspath.ExtensionJsx: ".js",
		tspath.ExtensionMjs: ".mjs",
		tspath.ExtensionCjs: ".cjs",
		// JSON is not transformed and must keep .json.
		tspath.ExtensionJson: ".json",
	}
	for in, want := range expected {
		got, ok := outputExtension(in, core.JsxEmitReactJSX)
		assert.Assert(t, ok, "expected a mapping for %q", in)
		assert.Equal(t, want, got, "mapping for %q", in)
	}

	// Under "jsx": "preserve", .tsx and .jsx files emit .jsx; nothing else
	// changes.
	for in, want := range expected {
		if in == tspath.ExtensionTsx || in == tspath.ExtensionJsx {
			want = ".jsx"
		}
		got, ok := outputExtension(in, core.JsxEmitPreserve)
		assert.Assert(t, ok, "expected a mapping for %q under jsx preserve", in)
		assert.Equal(t, want, got, "mapping for %q under jsx preserve", in)
	}

	for _, unknown := range []string{"", ".node", ".wasm", ".css", ".vue", ".tsbuildinfo"} {
		_, ok := outputExtension(unknown, core.JsxEmitNone)
		assert.Assert(t, !ok, "expected no mapping for %q", unknown)
	}
}
