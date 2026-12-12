// Reviewing an agent's code on the board, in a real browser: its changes as it
// writes them (uncommitted too), comments on lines sent to the agent at once,
// files marked viewed, and read-only once the order is done.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startKitchen, until } from './support/kitchen.mjs';
import { chrome, openPage } from './support/browser.mjs';

const skip = chrome() ? false : 'no Chrome on this machine';
const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const DATE = 'export const date = (d) => `${d.getDate()}.${d.getMonth()}`;\n';

describe('reviewing the code', { skip, concurrency: false }, () => {
  let k, p, id, tree;
  before(async () => {
    k = await startKitchen({ config: { parallel: 1 } });
    write(path.join(k.repo, 'src/date.js'), DATE);
    g(k.repo, 'add', '.');
    g(k.repo, 'commit', '-q', '-m', 'dates');
    id = (await k.post('/api/tickets', { body: 'Fix the month', ingredients: ['worktree'] })).body.id;
    const t = await until(async () => { const x = await k.task(id); return x.worktree?.path && x.agent?.status && x.agent.status !== 'starting' && x; }, { what: 'cooking' });
    tree = t.worktree.path;
    g(k.repo, 'worktree', 'add', '-q', '-b', t.worktree.branch, tree);
    // The agent's work so far: a commit, an edit not committed, a new file not added.
    write(path.join(tree, 'src/date.js'), DATE.replace('getMonth()', 'getMonth() + 1'));
    g(tree, 'commit', '-q', '-am', 'Fix the month');
    write(path.join(tree, 'src/date.js'), `// Months count from 0.\n${DATE.replace('getMonth()', 'getMonth() + 1')}`);
    write(path.join(tree, 'test/date.test.js'), 'import { date } from "../src/date.js";\n');
    p = await openPage(`${k.url}/#/kitchen/${id}/changes`);
    await p.until('!!document.querySelector("[data-dfile]")', 'the changes to show');
  });
  after(async () => { await p?.close(); await k?.stop(); });

  test('while it cooks: every file, uncommitted ones too, with counts and both line numbers', async () => {
    const files = await p.eval('[...document.querySelectorAll("[data-dfile]")].map((x) => x.dataset.dfile)');
    assert.deepEqual(files.sort(), ['src/date.js', 'test/date.test.js']);
    assert.equal(await p.text('[data-dfile="test/date.test.js"] .st'), 'new');
    assert.equal(await p.text('[data-dfile="src/date.js"] .st'), null, 'a changed file needs no word');
    assert.equal(await p.text('[data-dfile="test/date.test.js"] .counts'), '+1');
    // The files and their diff, and nothing about commits, the branch or the worktree.
    assert.doesNotMatch(await p.text('.changes'), /commit|branch|worktree|Fix the month/i);
    // The line added: no old number, new number 2.
    const nos = await p.eval('[...document.querySelector(\'[data-dfile="src/date.js"] .ln.add[data-line="1"]\').querySelectorAll(".no")].map((x) => x.textContent)');
    assert.deepEqual(nos, ['', '1']);
  });

  test('C opens the Changes tab, as T, R and O open theirs', async () => {
    await p.key('o');
    await p.until('document.querySelector(\'#detail .tabs [data-tab="order"]\').classList.contains("on")', 'the order tab');
    await p.key('c');
    await p.until('document.querySelector(\'#detail .tabs [data-tab="changes"]\').classList.contains("on") && !!document.querySelector("[data-dfile]")', 'the changes tab');
    assert.equal(await p.text('#detail .tabs [data-tab="changes"] kbd'), 'C', 'the key is shown on the tab');
  });

  test('a comment on a line, with a word to go with it, goes to the agent as one message', async () => {
    await p.click('[data-dfile="src/date.js"] .ln.add[data-line="2"] .cmt');
    await p.until('!document.querySelector(".comment-pop").hidden', 'the comment box');
    await p.type('.comment-pop textarea', 'Pad the month to two digits.');
    await p.click('.comment-pop [data-pop=add]');
    await p.until('!!document.querySelector(".diff .rc")', 'the comment on its line');
    assert.equal(await p.text('[data-act=send-review]'), 'Send 1 comment to the agent');
    await p.type('.review-send textarea', 'Otherwise good.');
    await p.click('[data-act=send-review]');
    const t = await k.task(id);
    const said = await until(() => k.called('agent', 'prompt', t.agent.name).map((c) => c[3]).find((x) => /Review comments/.test(x)), { what: 'the review to reach the agent' });
    assert.match(said, /`src\/date\.js:2` \(`export const date = \(d\) => `\$\{d\.getDate\(\)\}\.\$\{d\.getMonth\(\) \+ 1\}`;`\): Pad the month to two digits\./, 'where, the code as it is (no + before it), and what');
    assert.match(said, /Otherwise good\.$/);
    await p.until('!document.querySelector(".diff .rc") && !document.querySelector("[data-act=send-review]")', 'the comments to be gone, sent');
    assert.equal(await p.eval(`localStorage.getItem('lpf-review-${id}')`), null);
  });

  test('a file marked viewed folds away; folding all, then again, opens it', async () => {
    await p.eval('(() => { const c = document.querySelector(\'[data-viewed="test/date.test.js"]\'); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); })()');
    await p.until('document.querySelector(\'[data-dfile="test/date.test.js"]\').classList.contains("shut")', 'it to fold');
    await p.click('[data-act=fold-all]');
    assert.equal(await p.eval('document.querySelectorAll(".dfile.shut").length'), 2, 'one was open: all fold');
    await p.click('[data-act=fold-all]');
    assert.equal(await p.eval('document.querySelectorAll(".dfile.shut").length'), 0, 'all were folded: all open');
  });

  test('a viewed file that changes again is unviewed', async () => {
    write(path.join(tree, 'test/date.test.js'), 'import { date } from "../src/date.js";\nimport assert from "node:assert";\n');
    await p.until('!document.querySelector(\'[data-viewed="test/date.test.js"]\').checked', 'it to be unviewed', 15000);
  });

  test('done: the changes stay to read, but there is nothing to comment on', async () => {
    g(tree, 'add', '-A');
    g(tree, 'commit', '-q', '-m', 'the rest');
    await k.post(`/api/tasks/${id}/served`);
    await p.until('!!document.querySelector("[data-dfile]") && !document.querySelector(".diff .cmt")', 'read-only changes', 15000);
    assert.deepEqual(p.errors, []);
  });
});
