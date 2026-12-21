// The coding agent the kitchen runs on: Claude Code or opencode. Everything
// lpf knows of one is here: herdr's name for it, how to start it, how to name
// a model, and what its screen says when it is stopped by a usage limit, asks
// to trust a folder, or has a dialog open over the prompt.
//
// "harness" in config.json picks one; "harnesses": { "<id>": { ... } } there
// overrides any field of it (args, grades, and the patterns as strings),
// so a machine that runs a different version needs no change to the code.

export const HARNESSES = {
  claude: {
    name: 'Claude Code',
    kind: 'claude',
    args: ['--permission-mode', 'auto'],
    env: {},
    // The effort (how hard the model thinks) is a flag of its own.
    modelArgs: (m, effort) => [...(m ? ['--model', m] : []), ...(effort ? ['--effort', effort] : [])],
    grades: { simple: 'haiku', classic: 'sonnet', exquisite: 'opus' },
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effortHint: 'low, medium, high, xhigh or max',
    models: ['opus', 'sonnet', 'haiku'],
    modelHint: 'opus, sonnet, haiku, or a full model id',
    usageLimit: /usage limit reached|hit your .{0,20}limit/i,
    // Asked in a folder it has not seen: the second option, "Yes, I trust this folder".
    trust: /trust this folder/i,
    trustKeys: ['Down', 'Enter'],
    // An offer, a survey or a tip over the prompt eats what is sent next. It
    // says how to leave it, and Escape leaves it.
    dialog: /Esc to (cancel|exit|skip|dismiss|close)|Enter to confirm/i,
  },
  opencode: {
    name: 'opencode',
    kind: 'opencode',
    // Plain opencode: no flags and no config of lpf's, only the model. Its
    // permissions are the person's own opencode setup.
    args: [],
    env: {},
    // The model only, as provider/model (opencode 1). A model it does not know
    // is skipped without a word, and the agent gets the model last used by any
    // opencode: so nothing is added to it, not even an effort (model#high).
    modelArgs: (m) => (m ? ['--model', m] : []),
    grades: { simple: 'anthropic/claude-haiku-5-5', classic: 'anthropic/claude-sonnet-5-5', exquisite: 'anthropic/claude-opus-5-5' },
    models: ['anthropic/claude-opus-5-5', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-haiku-5-5'],
    modelHint: 'provider/model, as opencode names it (opencode models lists them)',
    // No effort: opencode 1's full-screen command takes no variant (model#high
    // is for opencode run), and a model with one is not a model it knows.
    efforts: [],
    effortHint: '',
    // A provider's limit shows as an error in the session.
    usageLimit: /rate limit|usage limit|quota exceeded|too many requests|\b429\b/i,
    // The brief is sent as the first message, not read from a file: the file
    // is outside the project, and plain opencode asks before reading there.
    briefInline: true,
    // No trust question, and no dialog is cleared: Escape in opencode stops
    // the agent's work.
    trust: null,
    trustKeys: [],
    dialog: null,
  },
};

const PATTERNS = ['usageLimit', 'trust', 'dialog'];

// The harness by id, with the config's overrides on top.
export function harness(id = 'claude', overrides = {}) {
  const base = HARNESSES[id] || HARNESSES.claude;
  const o = overrides?.[id] || {};
  const h = { id: HARNESSES[id] ? id : 'claude', ...base, ...o };
  for (const p of PATTERNS) if (typeof o[p] === 'string') h[p] = o[p] ? new RegExp(o[p], 'i') : null;
  h.env = { ...base.env, ...o.env };
  h.grades = { ...base.grades, ...o.grades };
  return h;
}

// The flags an agent starts with: the harness's own, then its model and effort.
export const startArgs = (h, model, effort) => [...h.args, ...h.modelArgs(model || '', effort || '')];
