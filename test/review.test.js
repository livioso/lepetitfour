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
    assert.equal(await p.text('[data-act=send-review]'), 'Send 1 comment');
    await p.type('.review-send textarea', 'Otherwise good.');
    await p.click('[data-act=send-review]');
    const t = await k.task(id);
    const said = await until(() => k.called('agent', 'prompt', t.agent.name).map((c) => c[3]).find((x) => /Review comments/.test(x)), { what: 'the review to reach the agent' });
    assert.match(said, /`src\/date\.js:2` \(`export const date = \(d\) => `\$\{d\.getDate\(\)\}\.\$\{d\.getMonth\(\) \+ 1\}`;`\): Pad the month to two digits\./, 'where, the code as it is (no + before it), and what');
    assert.match(said, /Otherwise good\.$/);
    await p.until('!document.querySelector(".diff .rc") && document.querySelector(".review-send textarea").value === ""', 'the comments to be gone, sent');
    assert.equal(await p.eval(`localStorage.getItem('lpf-review-${id}')`), null);
  });

  test('a comment is written under its line, and a stray click, a redraw or another tab loses nothing', async () => {
    const L = '[data-dfile="src/date.js"] .ln.add[data-line="2"]';
    await p.click(`${L} .cmt`);
    assert.ok(await p.eval(`document.querySelector('${L}').nextElementSibling.matches('.comment-pop')`), 'under its line, not over the code');
    await p.type('.comment-pop textarea', 'Pad');
    await p.click('.dhead .path');
    assert.equal(await p.eval('document.querySelector(".comment-pop").hidden'), false, 'a stray click keeps it');
    await p.eval('document.querySelector(".comment-pop textarea").focus()');
    write(path.join(tree, 'src/date.js'), `// One line more.\n// Months count from 0.\n${DATE.replace('getMonth()', 'getMonth() + 1')}`);
    await p.until('/One line more/.test(document.querySelector(".diff").textContent)', 'the redraw', 15000);
    await p.type('.comment-pop textarea', ' it.');
    assert.ok(await p.eval('document.activeElement.matches(".comment-pop textarea")'), 'the cursor stays');
    assert.equal(await p.eval('document.querySelector(".comment-pop").previousElementSibling.dataset.line'), '3', 'it follows its line');
    await p.click('#detail .tabs [data-tab="order"]');
    await p.until(`/Pad it\\./.test(localStorage.getItem('lpf-review-${id}'))`, 'it to be kept as a comment');
    await p.click('#detail .tabs [data-tab="changes"]');
    await p.until('document.querySelector(".rc")?.previousElementSibling.dataset.line === "3"', 'the comment under its line, where it is now');
    write(path.join(tree, 'src/date.js'), '// All new.\n');
    await p.until('!!document.querySelector(".rc-was")', 'a comment whose line is gone to say so', 15000);
    await p.click('.rc [data-rm-comment]');
    await p.until('!document.querySelector(".rc")', 'it to be deleted');
  });

  test('a message with no comment; the note keeps the cursor while the agent writes', async () => {
    await p.type('.review-send textarea', 'Looks ');
    write(path.join(tree, 'src/date.js'), `// Months count from 0.\n${DATE.replace('getMonth()', 'getMonth() + 1')}`);
    await p.until('/Months count/.test(document.querySelector(".diff").textContent)', 'the redraw', 15000);
    await p.send('Input.insertText', { text: 'good.' });
    assert.equal(await p.eval('document.querySelector(".review-send textarea").value'), 'Looks good.');
    await p.click('[data-act=send-review]');
    const t = await k.task(id);
    await until(() => k.called('agent', 'prompt', t.agent.name).some((c) => /Looks good\.$/.test(c[3])), { what: 'the message to reach the agent' });
  });

  test('still writing one comment, then another is edited, or all are sent: none is lost', async () => {
    const stored = () => p.eval(`JSON.parse(localStorage.getItem('lpf-review-${id}') || '[]').map((c) => c.text)`);
    const at = (n) => `[data-dfile="src/date.js"] .ln.add[data-line="${n}"] .cmt`;
    await p.click(at(1));
    await p.type('.comment-pop textarea', 'One');
    await p.click(at(2));
    assert.deepEqual(await stored(), ['One'], 'another line: the first is kept');
    await p.type('.comment-pop textarea', 'Two');
    await p.click('[data-edit-comment="0"] .rc-acts button');
    assert.deepEqual(await stored(), ['One', 'Two'], 'Edit on the first: the second is kept');
    assert.equal(await p.eval('document.querySelector(".comment-pop textarea").value'), 'One');
    await p.type('.comment-pop textarea', ' more');
    await p.click('[data-rm-comment="1"]');
    const left = await stored();
    assert.equal(left.length, 1, 'only the one deleted goes');
    assert.match(left[0], /more/, 'and the edit is kept');
    await p.click(at(2));
    await p.type('.comment-pop textarea', 'Three');
    await p.click('[data-act=send-review]');
    const t = await k.task(id);
    await until(() => k.called('agent', 'prompt', t.agent.name).some((c) => /more[^]*Three/.test(c[3])), { what: 'both, the unfinished one too, to reach the agent' });
    await p.until('!document.querySelector(".rc") && document.querySelector(".comment-pop").hidden', 'nothing left behind');
    // Added while a message is on its way: it stays.
    await p.type('.review-send textarea', 'On its way.');
    await p.eval(`(() => { const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (/feedback$/.test(a[0])) { await new Promise((ok) => setTimeout(ok, 400)); window.fetch = f; window.answered = true; } return r; }; })()`);
    await p.click('[data-act=send-review]');
    await p.click(at(1));
    await p.type('.comment-pop textarea', 'Late');
    await p.click('.comment-pop [data-pop=add]');
    await p.until('window.answered && document.querySelector(".review-send textarea").value === ""', 'it to be sent');
    assert.deepEqual(await stored(), ['Late']);
    await p.click('.rc [data-rm-comment]');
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
