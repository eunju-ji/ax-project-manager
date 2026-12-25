const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require("../../scripts/ontology-require.cjs").ontologyRequire("@playwright/test");
const { createPreview } = require('../../scripts/manager-preview.cjs');

test('project title, pin and completion are separate controls on desktop and mobile', async () => {
  const server = createPreview('local', { editable: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    for (const width of [1280, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.goto('http://127.0.0.1:' + server.address().port);
      const row = page.locator('.unified-toggle[data-id="P-drive"]');
      const title = row.locator('.wbs-title-toggle');
      const overview = page.locator('#project-P-drive > .wbs-overview');
      const complete = overview.locator('[data-action="project-lifecycle"]');
      await title.waitFor();
      if (await title.getAttribute('aria-expanded') === 'true') await title.press('Enter');
      assert.equal(await complete.count(), 0);
      await title.press('Space');
      await complete.waitFor();
      await title.locator('strong').evaluate(el => { el.textContent = '긴 합성 프로젝트 이름으로 제목 줄바꿈 확인'; });
      await complete.scrollIntoViewIfNeeded();
      assert.equal((await complete.innerText()).trim(), '\uC885\uB8CC\uD558\uAE30');
      assert.equal(await row.locator('.project-lifecycle').count(), 0);
      const descBox = await overview.locator('.wbs-description').boundingBox();
      const actionBox = await complete.boundingBox();
      assert.ok(descBox.x + descBox.width <= actionBox.x);
      assert.ok(descBox.y < actionBox.y + actionBox.height && actionBox.y < descBox.y + descBox.height);
      assert.ok(actionBox.height >= (width <= 600 ? 44 : 36));
      assert.ok(await complete.evaluate(el => {
        const box = el.getBoundingClientRect();
        return !el.parentElement.closest('button,[role=button]') &&
          box.left >= 0 && box.right <= innerWidth &&
          el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }));
      const pin = row.locator('.project-pin');
      const before = await pin.getAttribute('aria-pressed');
      await pin.press('Enter');
      assert.notEqual(await pin.getAttribute('aria-pressed'), before);
      assert.equal(await title.getAttribute('aria-expanded'), 'true');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const paint = button => button.evaluate(el => {
        const css = getComputedStyle(el);
        return { bg: css.backgroundColor, ink: css.color, opacity: css.opacity };
      });
      assert.equal(await complete.locator('svg').isVisible(), true);
      const rest = await paint(complete);
      assert.equal(rest.bg, 'rgb(37, 63, 97)');
      assert.equal(rest.ink, 'rgb(255, 255, 255)');
      await complete.hover();
      assert.notEqual((await paint(complete)).bg, rest.bg);
      await page.mouse.down();
      const pressed = await paint(complete);
      await page.mouse.move(0, 0);
      await page.mouse.up();
      assert.notEqual(pressed.bg, rest.bg);
      await title.focus();
      for (let tab = 0; tab < 4 && !await complete.evaluate(el => el === document.activeElement); tab++) {
        await page.keyboard.press('Tab');
      }
      assert.ok(await complete.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle === 'solid'));
      await complete.evaluate(el => { el.disabled = true; });
      await complete.hover({ force: true });
      const disabled = await paint(complete);
      assert.equal(disabled.bg, rest.bg);
      assert.equal(disabled.ink, rest.ink);
      assert.ok(Number(disabled.opacity) < 1);
      await complete.evaluate(el => { el.disabled = false; });
      const dialogs = [];
      page.once('dialog', d => { dialogs.push(d.message()); void d.dismiss(); });
      await complete.press('Enter');
      await page.waitForTimeout(100);
      assert.equal(dialogs.length, 1);
      assert.match(dialogs[0], /프로젝트를 종료할까요\?/);
      assert.match(dialogs[0], /진척 집계에서 빠지고/);
      assert.equal(await complete.count(), 1, '취소하면 종료되지 않아야 합니다');
      page.once('dialog', d => { dialogs.push(d.message()); void d.accept(); });
      await complete.press('Enter');
      const resume = page.locator('.closed-projects-list li > .project-lifecycle[data-id="P-drive"][data-value="active"]');
      await resume.waitFor();
      await resume.press('Space');
      await complete.waitFor();
      assert.equal(dialogs.length, 2, '다시 진행은 확인 없이 바로 바뀌어야 합니다');
      const addTask = page.locator('#project-P-drive > .ghost-add');
      await addTask.click();
      const save = page.locator('#correction-form .inline-save');
      const cancel = page.locator('#correction-form .inline-cancel');
      assert.notEqual((await paint(save)).bg, (await paint(cancel)).bg);
      for (const button of [save, cancel]) {
        const box = await button.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify({ width, box }));
        if (width <= 600) assert.ok(box.height >= 44);
      }
      await cancel.click();
      assert.equal(await save.count(), 0);
      await page.locator('#project-P-drive .gantt-task-toggle').first().click();
      await page.locator('.task-drawer .drawer-history > .ghost-add').click();
      assert.notEqual((await paint(save)).bg, (await paint(cancel)).bg);
      await cancel.click();
      assert.equal(await save.count(), 0);
      await page.goto('http://127.0.0.1:' + server.address().port + '/ax-manager/index.html?workspaceId=preview&view=admin#admin-project/P-drive');
      await page.locator('.admin-status-actions .project-lifecycle').waitFor();
      await page.close();
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
