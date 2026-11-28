import { useMemo, useRef, useEffect, useState } from "react";
import { create, StoreApi, UseBoundStore } from "zustand";
import { querystring, QueryStringFormat } from "zustand-querystring";
import {
  marked,
  createFormat as createMarkedFormat,
} from "zustand-querystring/format/marked";
import { createFormat as createPlainFormat } from "zustand-querystring/format/plain";
import { json } from "zustand-querystring/format/json";
import {
  Title,
  Text,
  Card,
  Stack,
  Group,
  TextInput,
  Switch,
  Button,
  Code,
  SegmentedControl,
  Badge,
  Divider,
  TagsInput,
  NumberInput,
  Chip,
} from "@mantine/core";

// Available filter options for the dynamic filters demo
const DYNAMIC_FILTER_OPTIONS: Record<string, (string | number)[]> = {
  "gpus.architecture": ["Blackwell", "Ada", "Ampere", "Hopper"],
  "gpus.memory": [8, 16, 24, 48, 80],
  os: ["Ubuntu", "CentOS", "Windows"],
};

// ─── Workaround: comma-based arraySeparator + dynamic keys ──────────────────
//
// When using a non-repeat arraySeparator (e.g. ',') with dynamic keys like
// Record<string, (string|number)[]>, the parser can't distinguish a single-
// element array from a scalar string (e.g. os=CentOS — is it "CentOS" or
// ["CentOS"]?). This only affects dynamic keys where initialState has no
// type hint. With arraySeparator='repeat' (the default) there's no ambiguity.
//
// These helpers normalize the parsed value to always be an array.

/** Ensure a value that may have been parsed as a scalar is always an array. */
function asArray<T>(value: unknown): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value as T];
}

// Settings store - persisted under "settings" key in marked format
interface SettingsState {
  format: "marked" | "plain" | "json";
  mode: "namespaced" | "standalone";
  prefix: string;
  // Plain format options
  plainOptions: {
    entrySeparator: string;
    nestingSeparator: string;
    arraySeparator: string;
    escapeChar: string;
    nullString: string;
    undefinedString: string;
    infinityString: string;
    negativeInfinityString: string;
    nanString: string;
  };
  // Marked format options
  markedOptions: {
    typeObject: string;
    typeArray: string;
    typeString: string;
    typePrimitive: string;
    separator: string;
    terminator: string;
    escapeChar: string;
    datePrefix: string;
  };
  setFormat: (v: "marked" | "plain" | "json") => void;
  setMode: (v: "namespaced" | "standalone") => void;
  setPrefix: (v: string) => void;
  setPlainOptions: (v: Partial<SettingsState["plainOptions"]>) => void;
  setMarkedOptions: (v: Partial<SettingsState["markedOptions"]>) => void;
}

const defaultPlainOptions = {
  entrySeparator: ",",
  nestingSeparator: ".",
  arraySeparator: ",",
  escapeChar: "_",
  nullString: "null",
  undefinedString: "undefined",
  infinityString: "Infinity",
  negativeInfinityString: "-Infinity",
  nanString: "NaN",
};

const defaultMarkedOptions = {
  typeObject: ".",
  typeArray: "@",
  typeString: "=",
  typePrimitive: ":",
  separator: ",",
  terminator: "~",
  escapeChar: "_",
  datePrefix: "D",
};

// The option inputs, one Group per row.
type OptionRow<K extends string> = {
  mt?: "sm";
  fields: { key: K; label: string; required?: boolean }[];
};

const PLAIN_OPTION_ROWS: OptionRow<keyof SettingsState["plainOptions"]>[] = [
  {
    fields: [
      { key: "entrySeparator", label: "Entry Separator", required: true },
      { key: "nestingSeparator", label: "Nesting Separator", required: true },
      { key: "escapeChar", label: "Escape Char", required: true },
      { key: "arraySeparator", label: "Array Separator", required: true },
    ],
  },
  {
    mt: "sm",
    fields: [
      { key: "nullString", label: "Null String" },
      { key: "undefinedString", label: "Undefined String" },
    ],
  },
  {
    fields: [
      { key: "infinityString", label: "Infinity String" },
      { key: "negativeInfinityString", label: "-Infinity String" },
      { key: "nanString", label: "NaN String" },
    ],
  },
];

const MARKED_OPTION_ROWS: OptionRow<keyof SettingsState["markedOptions"]>[] = [
  {
    fields: [
      { key: "typeObject", label: "Type Object", required: true },
      { key: "typeArray", label: "Type Array", required: true },
      { key: "typeString", label: "Type String", required: true },
      { key: "typePrimitive", label: "Type Primitive", required: true },
    ],
  },
  {
    mt: "sm",
    fields: [
      { key: "separator", label: "Separator", required: true },
      { key: "terminator", label: "Terminator", required: true },
      { key: "escapeChar", label: "Escape Char", required: true },
      { key: "datePrefix", label: "Date Prefix", required: true },
    ],
  },
];

function OptionRows<O extends Record<string, string>>({
  rows,
  values,
  onChange,
}: {
  rows: OptionRow<Extract<keyof O, string>>[];
  values: O;
  onChange: (options: Partial<O>) => void;
}) {
  return (
    <>
      {rows.map((row, i) => (
        <Group key={i} grow align="flex-start" mt={row.mt}>
          {row.fields.map(({ key, label, required }, j) => (
            <TextInput
              key={j}
              label={label}
              value={values[key]}
              onChange={(e) =>
                onChange({ [key]: e.target.value } as Partial<O>)
              }
              size="xs"
              error={required ? !values[key] : undefined}
            />
          ))}
        </Group>
      ))}
    </>
  );
}

const useSettings = create<SettingsState>()(
  querystring(
    (set) => ({
      format: "marked",
      mode: "standalone",
      prefix: "",
      plainOptions: defaultPlainOptions,
      markedOptions: defaultMarkedOptions,
      setFormat: (format) => set({ format }),
      setMode: (mode) => set({ mode }),
      setPrefix: (prefix) => set({ prefix }),
      setPlainOptions: (opts) =>
        set((s) => ({ plainOptions: { ...s.plainOptions, ...opts } })),
      setMarkedOptions: (opts) =>
        set((s) => ({ markedOptions: { ...s.markedOptions, ...opts } })),
    }),
    {
      format: marked,
      key: "settings",
      select: () => ({
        format: true,
        mode: true,
        prefix: true,
        plainOptions: true,
        markedOptions: true,
      }),
    },
  ),
);

// Playground state store - format/mode/prefix controlled by settings
interface PlaygroundState {
  // Primitives
  search: string;
  count: number;
  enabled: boolean;
  // Complex types
  tags: string[];
  filters: {
    category: string;
    minPrice: number;
    maxPrice: number;
  };
  // Dynamic filters: Record<string, (string|number)[]> with dotted keys
  dynamicFilters: Record<string, (string | number)[]>;
  // Actions
  setSearch: (v: string) => void;
  setCount: (v: number) => void;
  setEnabled: (v: boolean) => void;
  setTags: (v: string[]) => void;
  setCategory: (v: string) => void;
  setMinPrice: (v: number) => void;
  setMaxPrice: (v: number) => void;
  toggleDynamicFilter: (key: string, value: string | number) => void;
  clearDynamicFilters: () => void;
  reset: () => void;
}

const initialState = {
  search: "",
  count: 0,
  enabled: false,
  tags: [] as string[],
  filters: {
    category: "",
    minPrice: 0,
    maxPrice: 1000,
  },
  dynamicFilters: {} as Record<string, (string | number)[]>,
};

type ModeType = "namespaced" | "standalone";

function createPlaygroundStore(
  format: QueryStringFormat,
  mode: ModeType,
  prefix: string,
): UseBoundStore<StoreApi<PlaygroundState>> {
  return create<PlaygroundState>()(
    querystring(
      (set) => ({
        ...initialState,
        setSearch: (search) => set({ search }),
        setCount: (count) => set({ count }),
        setEnabled: (enabled) => set({ enabled }),
        setTags: (tags) => set({ tags }),
        setCategory: (category) =>
          set((s) => ({ filters: { ...s.filters, category } })),
        setMinPrice: (minPrice) =>
          set((s) => ({ filters: { ...s.filters, minPrice } })),
        setMaxPrice: (maxPrice) =>
          set((s) => ({ filters: { ...s.filters, maxPrice } })),
        toggleDynamicFilter: (key, value) =>
          set((s) => {
            const current = asArray<string | number>(s.dynamicFilters[key]);
            const next = current.includes(value)
              ? current.filter((v) => v !== value)
              : [...current, value];
            const newFilters = { ...s.dynamicFilters };
            if (next.length === 0) {
              delete newFilters[key];
            } else {
              newFilters[key] = next;
            }
            return { dynamicFilters: newFilters };
          }),
        clearDynamicFilters: () => set({ dynamicFilters: {} }),
        reset: () => set(initialState),
      }),
      {
        format,
        key: mode === "namespaced" ? "state" : false,
        prefix,
        select: () => ({
          search: true,
          count: true,
          enabled: true,
          tags: true,
          filters: true,
          dynamicFilters: true,
        }),
      },
    ),
  );
}

export function Playground() {
  const settings = useSettings();
  const {
    format: formatType,
    mode,
    prefix,
    plainOptions,
    markedOptions,
  } = settings;
  const [formatError, setFormatError] = useState<string | null>(null);
  const lastValidFormatRef = useRef<QueryStringFormat>(marked);

  const format = useMemo(() => {
    try {
      let newFormat: QueryStringFormat;
      if (formatType === "marked") {
        newFormat = createMarkedFormat(markedOptions);
      } else if (formatType === "plain") {
        newFormat = createPlainFormat(plainOptions);
      } else {
        newFormat = json;
      }
      lastValidFormatRef.current = newFormat;
      setFormatError(null);
      return newFormat;
    } catch (err) {
      setFormatError(err instanceof Error ? err.message : String(err));
      return lastValidFormatRef.current;
    }
  }, [formatType, plainOptions, markedOptions]);

  // Store the last known good state to restore after format/mode change
  const savedStateRef = useRef<{
    search: string;
    count: number;
    enabled: boolean;
    tags: string[];
    filters: { category: string; minPrice: number; maxPrice: number };
    dynamicFilters: Record<string, (string | number)[]>;
  }>({
    ...initialState,
    tags: [],
    filters: { ...initialState.filters },
    dynamicFilters: {},
  });
  const prevConfigRef = useRef({
    formatType,
    mode,
    prefix,
    plainOptions,
    markedOptions,
  });
  const prevStoreRef = useRef<UseBoundStore<StoreApi<PlaygroundState>> | null>(
    null,
  );

  const useStore = useMemo(() => {
    const configChanged =
      prevConfigRef.current.formatType !== formatType ||
      prevConfigRef.current.mode !== mode ||
      prevConfigRef.current.prefix !== prefix ||
      JSON.stringify(prevConfigRef.current.plainOptions) !==
        JSON.stringify(plainOptions) ||
      JSON.stringify(prevConfigRef.current.markedOptions) !==
        JSON.stringify(markedOptions);

    // If config changed, reset the OLD store first to clear URL
    if (configChanged && prevStoreRef.current) {
      prevStoreRef.current.getState().reset();
    }

    // Now create new store (URL is clean)
    const store = createPlaygroundStore(format, mode, prefix);
    prevStoreRef.current = store;

    if (configChanged) {
      prevConfigRef.current = {
        formatType,
        mode,
        prefix,
        plainOptions,
        markedOptions,
      };
      // Restore saved state
      const s = savedStateRef.current;
      store.setState({
        search: s.search,
        count: s.count,
        enabled: s.enabled,
        tags: [...s.tags],
        filters: { ...s.filters },
        dynamicFilters: { ...s.dynamicFilters },
      });
    }

    return store;
  }, [format, formatType, mode, prefix, plainOptions, markedOptions]);

  const state = useStore();

  // Save current state whenever it changes
  useEffect(() => {
    savedStateRef.current = {
      search: state.search,
      count: state.count,
      enabled: state.enabled,
      tags: state.tags,
      filters: state.filters,
      dynamicFilters: state.dynamicFilters,
    };
  }, [
    state.search,
    state.count,
    state.enabled,
    state.tags,
    state.filters,
    state.dynamicFilters,
  ]);

  const stateSnapshot = {
    search: state.search,
    count: state.count,
    enabled: state.enabled,
    tags: state.tags,
    filters: state.filters,
    dynamicFilters: state.dynamicFilters,
  };

  return (
    <Stack gap="xl">
      <Card shadow="sm" padding="lg" radius="md" withBorder>
        <Group justify="space-between" align="center" mb="md">
          <Title order={4}>Configuration</Title>
          {formatError && (
            <Text size="sm" c="red" fw={500}>
              ⚠ {formatError}
            </Text>
          )}
        </Group>
        <Group grow align="flex-start">
          <div>
            <Text size="sm" fw={500} mb="xs">
              Format
            </Text>
            <SegmentedControl
              value={formatType}
              onChange={(v) =>
                settings.setFormat(v as "marked" | "plain" | "json")
              }
              data={[
                { label: "Marked", value: "marked" },
                { label: "Plain", value: "plain" },
                { label: "JSON", value: "json" },
              ]}
              fullWidth
            />
          </div>
          <div>
            <Text size="sm" fw={500} mb="xs">
              Mode
            </Text>
            <SegmentedControl
              value={mode}
              onChange={(v) =>
                settings.setMode(v as "namespaced" | "standalone")
              }
              data={[
                { label: "Standalone", value: "standalone" },
                { label: "Namespaced", value: "namespaced" },
              ]}
              fullWidth
            />
          </div>
          <div>
            <Text size="sm" fw={500} mb="xs">
              Prefix
            </Text>
            <TextInput
              value={prefix}
              onChange={(e) => settings.setPrefix(e.target.value)}
              placeholder="e.g., app_"
            />
          </div>
        </Group>

        {formatType !== "json" && (
          <>
            <Divider
              my="md"
              label={`${formatType === "marked" ? "Marked" : "Plain"} Options`}
              labelPosition="left"
            />

            {formatType === "plain" ? (
              <OptionRows
                rows={PLAIN_OPTION_ROWS}
                values={plainOptions}
                onChange={settings.setPlainOptions}
              />
            ) : (
              <OptionRows
                rows={MARKED_OPTION_ROWS}
                values={markedOptions}
                onChange={settings.setMarkedOptions}
              />
            )}
          </>
        )}
      </Card>

      <Group grow align="flex-start">
        <Card shadow="sm" padding="lg" radius="md" withBorder>
          <Group justify="space-between" mb="md">
            <Title order={4}>State Controls</Title>
            <Button variant="subtle" size="xs" onClick={state.reset}>
              Reset
            </Button>
          </Group>

          <Stack gap="md">
            <TextInput
              label="Search"
              value={state.search}
              onChange={(e) => state.setSearch(e.target.value)}
              placeholder="Type something..."
            />

            <NumberInput
              label="Count"
              value={state.count}
              onChange={(v) => state.setCount(Number(v) || 0)}
            />

            <Switch
              label="Enabled"
              checked={state.enabled}
              onChange={(e) => state.setEnabled(e.target.checked)}
            />

            <TagsInput
              label="Tags"
              value={state.tags.map(String)}
              onChange={state.setTags}
              placeholder="Add tags..."
            />

            <Divider label="Nested: filters" labelPosition="left" />

            <TextInput
              label="Category"
              value={state.filters.category}
              onChange={(e) => state.setCategory(e.target.value)}
              placeholder="Enter category"
            />

            <Group grow>
              <NumberInput
                label="Min Price"
                value={state.filters.minPrice}
                onChange={(v) => state.setMinPrice(Number(v) || 0)}
                min={0}
              />
              <NumberInput
                label="Max Price"
                value={state.filters.maxPrice}
                onChange={(v) => state.setMaxPrice(Number(v) || 0)}
                min={0}
              />
            </Group>

            <Divider
              label="Dynamic filters (dotted keys)"
              labelPosition="left"
            />

            <Group justify="space-between" align="center">
              <Text size="sm" c="dimmed">
                <Code>Record&lt;string, (string | number)[]&gt;</Code> with keys
                like <Code>gpus.architecture</Code>
              </Text>
              <Button
                variant="subtle"
                size="xs"
                onClick={state.clearDynamicFilters}
              >
                Clear
              </Button>
            </Group>

            {Object.entries(DYNAMIC_FILTER_OPTIONS).map(
              ([filterKey, options]) => {
                const values = asArray<string | number>(
                  state.dynamicFilters[filterKey],
                );
                return (
                  <div key={filterKey}>
                    <Text size="sm" fw={500} mb="xs">
                      {filterKey}
                    </Text>
                    <Chip.Group
                      multiple
                      value={values.map(String)}
                      onChange={(selected) => {
                        const current = values.map(String);
                        const added = (selected as string[]).filter(
                          (v) => !current.includes(v),
                        );
                        const removed = current.filter(
                          (v) => !(selected as string[]).includes(v),
                        );
                        // Resolve back to the original typed value (number or string)
                        const resolve = (s: string) =>
                          options.find((o) => String(o) === s) ?? s;
                        for (const v of added)
                          state.toggleDynamicFilter(filterKey, resolve(v));
                        for (const v of removed)
                          state.toggleDynamicFilter(filterKey, resolve(v));
                      }}
                    >
                      <Group gap="xs">
                        {options.map((opt) => (
                          <Chip key={String(opt)} value={String(opt)} size="sm">
                            {String(opt)}
                          </Chip>
                        ))}
                      </Group>
                    </Chip.Group>
                  </div>
                );
              },
            )}
          </Stack>
        </Card>

        <Stack gap="lg">
          <Card shadow="sm" padding="lg" radius="md" withBorder>
            <Title order={4} mb="md">
              Current State
            </Title>
            <Code block style={{ whiteSpace: "pre-wrap" }}>
              {JSON.stringify(stateSnapshot, null, 2)}
            </Code>
          </Card>

          <Card shadow="sm" padding="lg" radius="md" withBorder>
            <Title order={4} mb="md">
              URL Query String
            </Title>
            <Code block style={{ wordBreak: "break-all" }}>
              {(() => {
                const search = window.location.search;
                if (!search) return "(empty)";
                const parts = search.slice(1).split("&");
                const filtered = parts.filter(
                  (p) => !p.startsWith("settings="),
                );
                return filtered.length > 0
                  ? `?${filtered.join("&")}`
                  : "(empty)";
              })()}
            </Code>
            <Group mt="md" gap="xs">
              <Badge variant="light">Format: {formatType}</Badge>
              <Badge variant="light">Mode: {mode}</Badge>
              {prefix && <Badge variant="light">Prefix: {prefix}</Badge>}
            </Group>
          </Card>
        </Stack>
      </Group>

      <Card shadow="sm" padding="lg" radius="md" withBorder>
        <Title order={4} mb="md">
          Configuration Code
        </Title>
        <Code block>
          {(() => {
            const formatImport =
              formatType === "marked"
                ? "import { createFormat } from 'zustand-querystring/format/marked';"
                : "import { createFormat } from 'zustand-querystring/format/plain';";

            const hasCustomMarkedOptions =
              formatType === "marked" &&
              (markedOptions.typeObject !== "." ||
                markedOptions.typeArray !== "@" ||
                markedOptions.typeString !== "=" ||
                markedOptions.typePrimitive !== ":" ||
                markedOptions.separator !== "," ||
                markedOptions.terminator !== "~" ||
                markedOptions.escapeChar !== "_" ||
                markedOptions.datePrefix !== "D");

            const hasCustomPlainOptions =
              formatType === "plain" &&
              (plainOptions.entrySeparator !== "," ||
                plainOptions.nestingSeparator !== "." ||
                plainOptions.escapeChar !== "_" ||
                plainOptions.nullString !== "null" ||
                plainOptions.undefinedString !== "undefined" ||
                plainOptions.infinityString !== "Infinity" ||
                plainOptions.negativeInfinityString !== "-Infinity" ||
                plainOptions.nanString !== "NaN");

            const needsCreateFormat =
              hasCustomMarkedOptions || hasCustomPlainOptions;

            let formatConfig = "";
            if (needsCreateFormat) {
              if (formatType === "marked") {
                const opts: string[] = [];
                if (markedOptions.typeObject !== ".")
                  opts.push(`  typeObject: "${markedOptions.typeObject}"`);
                if (markedOptions.typeArray !== "@")
                  opts.push(`  typeArray: "${markedOptions.typeArray}"`);
                if (markedOptions.typeString !== "=")
                  opts.push(`  typeString: "${markedOptions.typeString}"`);
                if (markedOptions.typePrimitive !== ":")
                  opts.push(
                    `  typePrimitive: "${markedOptions.typePrimitive}"`,
                  );
                if (markedOptions.separator !== ",")
                  opts.push(`  separator: "${markedOptions.separator}"`);
                if (markedOptions.terminator !== "~")
                  opts.push(`  terminator: "${markedOptions.terminator}"`);
                if (markedOptions.escapeChar !== "_")
                  opts.push(`  escapeChar: "${markedOptions.escapeChar}"`);
                if (markedOptions.datePrefix !== "D")
                  opts.push(`  datePrefix: "${markedOptions.datePrefix}"`);
                formatConfig = `const format = createFormat({\n${opts.join(",\n")}\n});`;
              } else {
                const opts: string[] = [];
                if (plainOptions.entrySeparator !== ",")
                  opts.push(
                    `  entrySeparator: "${plainOptions.entrySeparator}"`,
                  );
                if (plainOptions.nestingSeparator !== ".")
                  opts.push(
                    `  nestingSeparator: "${plainOptions.nestingSeparator}"`,
                  );
                if (plainOptions.escapeChar !== "_")
                  opts.push(`  escapeChar: "${plainOptions.escapeChar}"`);
                if (plainOptions.nullString !== "null")
                  opts.push(`  nullString: "${plainOptions.nullString}"`);
                if (plainOptions.undefinedString !== "undefined")
                  opts.push(
                    `  undefinedString: "${plainOptions.undefinedString}"`,
                  );
                if (plainOptions.infinityString !== "Infinity")
                  opts.push(
                    `  infinityString: "${plainOptions.infinityString}"`,
                  );
                if (plainOptions.negativeInfinityString !== "-Infinity")
                  opts.push(
                    `  negativeInfinityString: "${plainOptions.negativeInfinityString}"`,
                  );
                if (plainOptions.nanString !== "NaN")
                  opts.push(`  nanString: "${plainOptions.nanString}"`);
                formatConfig = `const format = createFormat({\n${opts.join(",\n")}\n});`;
              }
            }

            const formatValue = needsCreateFormat ? "format" : formatType;

            return `import { create } from 'zustand';
import { querystring } from 'zustand-querystring';
${needsCreateFormat ? formatImport + "\n" : ""}
${formatConfig ? formatConfig + "\n\n" : ""}const useStore = create(
  querystring(
    (set) => ({ /* state */ }),
    {
      format: ${formatValue},
      key: ${mode === "namespaced" ? '"state"' : "false"},${prefix ? `\n      prefix: "${prefix}",` : ""}
      select: () => ({
        search: true,
        count: true,
        enabled: true,
        tags: true,
        filters: true,
        dynamicFilters: true,
      }),
    }
  )
);`;
          })()}
        </Code>
      </Card>
    </Stack>
  );
}
