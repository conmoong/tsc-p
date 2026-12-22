package tsoptions_test

import (
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/collections"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions"
	"github.com/microsoft/TypeScript/tsc/internal/tsoptions/tsoptionstest"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"gotest.tools/v3/assert"
)

func TestExtendedConfigInheritsCompilerOptionsPlugins(t *testing.T) {
	t.Parallel()

	pluginNames := func(t *testing.T, parsed *tsoptions.ParsedCommandLine) []string {
		t.Helper()
		rawMap, ok := parsed.Raw.(*collections.OrderedMap[string, any])
		assert.Assert(t, ok, "expected raw config to be an OrderedMap")
		compilerOptions, ok := rawMap.GetOrZero("compilerOptions").(*collections.OrderedMap[string, any])
		assert.Assert(t, ok, "expected compilerOptions to be an OrderedMap")
		plugins, ok := compilerOptions.GetOrZero("plugins").([]any)
		assert.Assert(t, ok, "expected compilerOptions.plugins to be an array")
		names := make([]string, 0, len(plugins))
		for _, plugin := range plugins {
			entry, ok := plugin.(*collections.OrderedMap[string, any])
			assert.Assert(t, ok, "expected a plugin entry to be an OrderedMap")
			name, ok := entry.GetOrZero("name").(string)
			assert.Assert(t, ok, "expected a plugin entry to have a string name")
			names = append(names, name)
		}
		return names
	}

	parse := func(t *testing.T, files map[string]string) *tsoptions.ParsedCommandLine {
		t.Helper()
		host := tsoptions.NewDefaultParseConfigHost(tsoptionstest.NewVFS(files, tspath.CaseSensitive))
		parsed, errors := tsoptions.GetParsedCommandLineOfConfigFile("/tsconfig.json", nil, nil, host, nil)
		assert.Assert(t, len(errors) == 0, "unexpected errors: %v", errors)
		return parsed
	}

	t.Run("inherited when the child declares none", func(t *testing.T) {
		t.Parallel()
		parsed := parse(t, map[string]string{
			"/tsconfig.base.json": `{
  "compilerOptions": { "plugins": [{ "name": "base-plugin" }] }
}`,
			"/tsconfig.json": `{
  "extends": "./tsconfig.base.json",
  "compilerOptions": { "module": "nodenext" }
}`,
			"/index.ts": "export {}",
		})
		assert.DeepEqual(t, pluginNames(t, parsed), []string{"base-plugin"})
	})

	t.Run("inherited when the child declares no compilerOptions at all", func(t *testing.T) {
		t.Parallel()
		parsed := parse(t, map[string]string{
			"/tsconfig.base.json": `{
  "compilerOptions": { "plugins": [{ "name": "base-plugin" }] }
}`,
			"/tsconfig.json": `{ "extends": "./tsconfig.base.json" }`,
			"/index.ts":      "export {}",
		})
		assert.DeepEqual(t, pluginNames(t, parsed), []string{"base-plugin"})
	})

	t.Run("the child's own plugins win", func(t *testing.T) {
		t.Parallel()
		parsed := parse(t, map[string]string{
			"/tsconfig.base.json": `{
  "compilerOptions": { "plugins": [{ "name": "base-plugin" }] }
}`,
			"/tsconfig.json": `{
  "extends": "./tsconfig.base.json",
  "compilerOptions": { "plugins": [{ "name": "child-plugin" }] }
}`,
			"/index.ts": "export {}",
		})
		assert.DeepEqual(t, pluginNames(t, parsed), []string{"child-plugin"})
	})

	t.Run("the last extends entry wins", func(t *testing.T) {
		t.Parallel()
		parsed := parse(t, map[string]string{
			"/first.json": `{
  "compilerOptions": { "plugins": [{ "name": "first-plugin" }] }
}`,
			"/second.json": `{
  "compilerOptions": { "plugins": [{ "name": "second-plugin" }] }
}`,
			"/tsconfig.json": `{ "extends": ["./first.json", "./second.json"] }`,
			"/index.ts":      "export {}",
		})
		assert.DeepEqual(t, pluginNames(t, parsed), []string{"second-plugin"})
	})
}
