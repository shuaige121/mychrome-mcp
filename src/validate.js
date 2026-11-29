/**
 * SCHEMA7 (contracts-batch7.md): every MCP tools/call is checked against its tool's published input schema before
 * anything happens: no queue, no presence, no page-event change, no Chrome or helper call. Ajv compiles the 20 schemas
 * once (draft-07, the Ajv default: the published schemas declare no $schema and use only keywords draft-07 and 2020-12
 * share); a schema Ajv cannot compile, or a keyword it does not know (strictSchema), stops the server at start, never a
 * call. No coercion, no defaults, no property removal: the arguments reach the tool exactly as sent, or not at all.
 *
 * Two tools carry rules checked here over the published schema (ADMISSION_RULES): task_plan's and site_flow's cannot be
 * stated without a top-level combinator (anyOf/allOf/if), which MCP clients may refuse in a tool's inputSchema and which
 * would not fit the tool-definition budget:
 *   task_plan: return_focus is required unless done:true; a done:true call is the release and is never refused
 *              (its other fields are ignored there, as before);
 *   site_flow (CATALOG1, in the place of the MCP routines tool): apply needs nonce, choices and url or tab;
 *              status/stop need nonce; capture needs tab and entry; verify needs url and entry; mark needs url and stale;
 *              catalog needs url.
 *   site_route (ROUTE9) had a url rule here until TIER1 retired the tool.
 * The routine runner, the site flow and the GUI call tools in-process and keep their own domain checks.
 * r2: a key the SDK's parsing would drop from `arguments` (`__proto__`) is refused on the raw message, before that parsing
 * (src/index.js guardRawToolCalls), and below the top level here as well (DROPPED_KEYS).
 *
 * A refusal is finite: the code (`invalid_arguments` | `unknown_tool`), the failing keyword from KEYWORDS and, only when it
 * is one of the tool's declared property names, the property. Never a submitted value, never an undeclared property name
 * (a hostile key inside `params` or an unknown argument is not echoed), never the tool name of an unknown tool.
 */
import Ajv from 'ajv';

/** The keywords a refusal may name; anything else Ajv reports reads `schema`. */
export const KEYWORDS = Object.freeze(['required', 'additionalProperties', 'type', 'enum', 'pattern', 'minimum', 'maximum',
  'minLength', 'maxLength', 'minItems', 'maxItems', 'anyOf', 'schema']);

const ACTION = actions => ({ required: ['action'], properties: { action: { enum: actions } } });
/** The conditional schemas over the published ones (see the header). Every property they name is a declared one. */
export const ADMISSION_RULES = Object.freeze({
  task_plan: { exempt: { required: ['done'], properties: { done: { const: true } } }, require: { required: ['return_focus'] } },
  site_flow: { require: { allOf: [
    { if: ACTION(['apply']), then: { allOf: [{ required: ['nonce', 'choices'] }, { anyOf: [{ required: ['url'] }, { required: ['tab'] }] }] } },
    { if: ACTION(['status', 'stop']), then: { required: ['nonce'] } },
    { if: ACTION(['capture']), then: { required: ['tab', 'entry'] } },
    { if: ACTION(['verify']), then: { required: ['url', 'entry'] } },
    { if: ACTION(['mark']), then: { required: ['url', 'stale'] } },
    { if: ACTION(['catalog']), then: { required: ['url'] } }
  ] } }
  // TIER1: site_route's rule went with the tool (src/index.js answers an older prompt's call before admission: retired).
});

/** Property names a rule schema requires or tests (to check they are all declared by the published schema). */
function namesIn(schema, out = new Set()) {
  if (Array.isArray(schema)) { for (const s of schema) namesIn(s, out); return out; }
  if (!schema || typeof schema !== 'object') return out;
  for (const n of schema.required ?? []) out.add(n);
  for (const n of Object.keys(schema.properties ?? {})) out.add(n);
  for (const key of ['allOf', 'anyOf', 'if', 'then', 'else']) if (schema[key]) namesIn(schema[key], out);
  return out;
}

/** The schema a tool's call is checked against: its published one, with its rule when it has one. */
export function admissionSchema(tool, rules = ADMISSION_RULES) {
  const published = tool.inputSchema, rule = rules[tool.name];
  if (!rule) return published;
  const declared = new Set(Object.keys(published.properties ?? {}));
  for (const n of namesIn([rule.exempt, rule.require])) {
    if (!declared.has(n)) throw new Error(`SCHEMA7: the ${tool.name} rule names an undeclared property ${n}`);
  }
  const checked = rule.require ? { allOf: [published, rule.require] } : published;
  return rule.exempt ? { if: rule.exempt, then: true, else: checked } : checked;
}

/** Ajv options: compile once, report the first error, never change the data, never print. */
export const AJV_OPTIONS = Object.freeze({ allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false,
  strictSchema: true, strictNumbers: true, strictTypes: false, strictTuples: false, strictRequired: false, logger: false });

/**
 * r2: own keys the SDK's tools/call parsing removes from `arguments` before a handler runs. Zod's record parser skips
 * `__proto__`; `constructor` and `prototype` pass unchanged, and values below the top level are passed through as they are
 * (pinned against the installed SDK: test/schema7.test.mjs sdk-key-handling). A JSON object carries only own enumerable
 * string keys, so this is the whole list.
 */
export const DROPPED_KEYS = Object.freeze(['__proto__']);
const hasDropped = v => v !== null && typeof v === 'object' && DROPPED_KEYS.some(k => Object.prototype.hasOwnProperty.call(v, k));
const holdsDropped = (v, depth) => v !== null && typeof v === 'object' && depth <= 16 &&
  (hasDropped(v) || Object.keys(v).some(k => holdsDropped(v[k], depth + 1)));   // deeper than any valid call: Ajv refuses it
/** An own dropped key in `args`: null, or the refusal fact — additionalProperties, under its declared top-level property. */
export function droppedKeyFact(args, declared) {
  if (args === null || typeof args !== 'object') return null;
  if (hasDropped(args)) return { keyword: 'additionalProperties' };
  const under = Object.keys(args).find(k => holdsDropped(args[k], 1));
  return under === undefined ? null : { keyword: 'additionalProperties', ...(declared.has(under) ? { path: under } : {}) };
}

const decode = s => s.replace(/~1/g, '/').replace(/~0/g, '~');

/** The one finite fact pair of a failed check: the keyword, and the declared property it concerns (or none). */
export function failingFact(errors, declared) {
  const list = Array.isArray(errors) ? errors : [];
  const own = name => typeof name === 'string' && declared.has(name) ? name : undefined;
  // r: an anyOf (runId or nonce) names its alternatives, never one of them as if it alone were missing.
  const any = list.find(e => e?.keyword === 'anyOf');
  if (any) {
    const alternatives = list.filter(e => e?.keyword === 'required' && typeof e.schemaPath === 'string' &&
      e.schemaPath.startsWith(`${any.schemaPath}/`)).map(e => own(e.params?.missingProperty));
    return { keyword: 'anyOf', ...(alternatives.length && alternatives.every(Boolean) ? { path: alternatives.join('|') } : {}) };
  }
  const e = list.find(x => x && !['if', 'allOf', 'then', 'else'].includes(x.keyword)) ?? list[0];
  const keyword = KEYWORDS.includes(e?.keyword) ? e.keyword : 'schema';
  if (keyword === 'required') { const path = own(e.params?.missingProperty); return { keyword, ...(path ? { path } : {}) }; }
  if (keyword === 'additionalProperties') return { keyword };   // the extra name is the caller's, never echoed
  const top = typeof e?.instancePath === 'string' && e.instancePath.startsWith('/') ? own(decode(e.instancePath.slice(1).split('/')[0])) : undefined;
  return { keyword, ...(top ? { path: top } : {}) };
}

const WHAT = {
  required: p => p ? `缺少参数 ${p}` : '缺少必需的参数',
  additionalProperties: () => '带了这个工具没有的参数',
  type: p => p ? `参数 ${p} 的类型不对` : '参数整体不是对象',
  enum: p => `参数 ${p ?? ''} 不是允许的取值`,
  pattern: p => `参数 ${p ?? ''} 的格式不对`,
  minimum: p => `参数 ${p ?? ''} 小于允许的最小值`,
  maximum: p => `参数 ${p ?? ''} 大于允许的最大值`,
  minLength: p => `参数 ${p ?? ''} 太短`,
  maxLength: p => `参数 ${p ?? ''} 太长`,
  minItems: p => `参数 ${p ?? ''} 的项太少`,
  maxItems: p => `参数 ${p ?? ''} 的项太多`,
  anyOf: p => p ? `参数 ${p.split('|').join(' 或 ')} 至少要给一个` : '缺少必需的参数组合',
  schema: () => '参数不符合输入格式'
};

/** The agent's text for a refusal: finite words, the known tool's name and declared property names only. */
export function refusalText({ code, tool = null, keyword, path }) {
  if (code === 'unknown_tool') {
    return '❌ 没有这个工具（unknown_tool）。这次什么也没做（not_sent）：没有排队、接管键鼠或读写页面。只用 tools/list 列出的 MyChrome 工具名。';
  }
  return `❌ ${tool} 的参数不合格：${WHAT[keyword](path)}（invalid_arguments: ${keyword}${path ? ` · ${path}` : ''}）。` +
    `这次什么也没做（not_sent）：没有排队、接管键鼠或读写页面。按 ${tool} 的输入格式改正后再调用一次；不要换别的工具绕过。`;
}

/**
 * Compile every tool's admission schema once. `check(name, args)` → null when the call may proceed, else the finite
 * refusal `{ code, keyword?, path?, tool? }` (tool: a known tool's name only). `args` undefined is the empty object
 * (as the dispatcher reads it); the arguments are only read.
 */
export function createToolAdmission(tools, { rules = ADMISSION_RULES, ajvOptions = AJV_OPTIONS } = {}) {
  const ajv = new Ajv({ ...ajvOptions });
  const entries = new Map();
  for (const tool of tools) {
    if (entries.has(tool.name)) throw new Error(`SCHEMA7: tool ${tool.name} listed twice`);
    entries.set(tool.name, { validate: ajv.compile(admissionSchema(tool, rules)),
      declared: new Set(Object.keys(tool.inputSchema?.properties ?? {})) });
  }
  return {
    names: [...entries.keys()],
    check(name, args) {
      const entry = typeof name === 'string' ? entries.get(name) : undefined;
      if (!entry) return { code: 'unknown_tool' };
      // r2: a key the SDK drops never reaches here at the top level (the raw guard refuses it); below it, it does.
      const dropped = droppedKeyFact(args, entry.declared);
      if (dropped) return { code: 'invalid_arguments', tool: name, ...dropped };
      if (entry.validate(args === undefined ? {} : args)) return null;
      return { code: 'invalid_arguments', tool: name, ...failingFact(entry.validate.errors, entry.declared) };
    },
    /** r2, the raw message (before the SDK parses it): a known tool's arguments holding a key the SDK would drop. */
    dropped(name, args) {
      const entry = typeof name === 'string' ? entries.get(name) : undefined;
      const fact = entry ? droppedKeyFact(args, entry.declared) : null;
      return fact ? { code: 'invalid_arguments', tool: name, ...fact } : null;
    }
  };
}

/** The MCP result of a refusal: not_sent, the finite facts as structured content, the fixed text. */
export function refusalResult(refusal) {
  const { code, keyword, path } = refusal;
  return { isError: true, content: [{ type: 'text', text: refusalText(refusal) }],
    structuredContent: { error: { code, stage: 'admission', inputDelivery: 'not_sent',
      ...(keyword ? { keyword } : {}), ...(path ? { path } : {}) } } };
}
