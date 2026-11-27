/**
 * トマトオク ブラウザE2E（Playwright）
 * iPhone SE相当で公式ランダム3問、補正タイム、ランキング送信、
 * モーダルフォーカス、ルール理由表示、練習モードを確認する。
 */
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { launchBrowser } from "./launch.js";
import { validateTranscript } from "../supabase/functions/tomatoku-competition/validator.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8099;
const N = 5;
const finalBank = JSON.parse(
  fs.readFileSync(path.join(ROOT, "generated/variable-stage-bank-v2.json"), "utf8")
);
const competitionDraw = JSON.parse(
  fs.readFileSync(path.join(ROOT, "generated/balanced-official-draw-v1.json"), "utf8")
);
const officialStageIds = competitionDraw.decks[0].slots[0].slice(0, 3);
const officialStages = officialStageIds.map((stageId) =>
  finalBank.stages.find((stage) => stage.id === stageId)
);

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let requested = decodeURIComponent(req.url.split("?")[0]);
      if (requested === "/") requested = "/index.html";
      const file = path.join(ROOT, requested);
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "text/plain",
      });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(PORT, () => resolve(server));
  });
}

function solveBoard(regionStrings) {
  const region = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      region[r * N + c] = regionStrings[r].charCodeAt(c) - 65;
    }
  }

  const colUsed = Array(N).fill(false);
  const regionUsed = Array(N).fill(false);
  const placed = [];
  const solutions = [];

  function visit(row) {
    if (row === N) {
      solutions.push(placed.slice());
      return;
    }

    for (let c = 0; c < N; c++) {
      if (colUsed[c]) continue;
      const area = region[row * N + c];
      if (regionUsed[area]) continue;
      if (row > 0 && Math.abs(placed[row - 1] - c) < 2) continue;

      colUsed[c] = true;
      regionUsed[area] = true;
      placed[row] = c;
      visit(row + 1);
      colUsed[c] = false;
      regionUsed[area] = false;
    }
  }

  visit(0);
  return solutions;
}

let pass = 0;
let fail = 0;
function ok(condition, message) {
  if (condition) pass++;
  else {
    fail++;
    console.log("  ✗ FAIL:", message);
  }
}

async function getRegions(page) {
  return page.evaluate(() => {
    const cells = [...document.querySelectorAll("#board .cell")];
    const rows = [];
    for (let r = 0; r < 5; r++) {
      let value = "";
      for (let c = 0; c < 5; c++) {
        const match = cells[r * 5 + c].className.match(/area-([A-E])/);
        value += match ? match[1] : "?";
      }
      rows.push(value);
    }
    return rows;
  });
}

async function clickCell(page, r, c) {
  await page.evaluate(
    ([row, col]) => {
      document.querySelectorAll("#board .cell")[row * 5 + col].click();
    },
    [r, c]
  );
}

async function solveCurrentStage(page) {
  const solutions = solveBoard(await getRegions(page));
  ok(solutions.length === 1, `表示中盤面が一意解 (got ${solutions.length})`);
  for (let r = 0; r < N; r++) {
    await clickCell(page, r, solutions[0][r]);
  }
}

async function waitForPlaying(page) {
  await page.waitForSelector("#screen-game.active #board .cell", {
    timeout: 6000,
  });
  await page.waitForFunction(
    () =>
      document.querySelector("#screen-game").classList.contains("active") &&
      !document.querySelector("#board .cell").disabled
  );
}

async function main() {
  const server = await startServer();
  const browser = await launchBrowser();
  const context = await browser.newContext({
    locale: "ja-JP",
    viewport: { width: 320, height: 568 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  // No request may escape to production; more specific routes below are local mocks.
  await page.route("**/*", route => new URL(route.request().url()).hostname === "localhost"
    ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.open = (value) => {
      const intent = new URL(value);
      if (intent.origin !== "https://x.com" || intent.pathname !== "/intent/post") throw new Error("Unexpected share URL");
      window.__lastShareData = { text: intent.searchParams.get("text") };
      return { opener: null };
    };
  });
  const countedStarts = [];
  await page.exposeFunction("recordTestPlayStart", slug => countedStarts.push(slug));
  await page.exposeFunction("getTestPlayStartCount", () => countedStarts.length);
  await page.route("https://chameleonjp-lab.github.io/chameleonjp_lab/play-start.js", route =>
    route.fulfill({ contentType: "text/javascript",
      headers: { "access-control-allow-origin": "*" },
      body: "export function recordPlayStart(slug) { return window.recordTestPlayStart(slug); }" }));

  let rpcRequests = 0;
  let competitionRequests = 0;
  let submitRequests = 0;
  let finishFailure = false;
  const finishBodies = [];
  let rankingHold = null;
  let rankingHttpFailure = false;

  await page.route("**/rest/v1/rpc/**", async (route) => {
    rpcRequests++;
    const url = new URL(route.request().url());
    const name = url.pathname.split("/").at(-1);
    const readOnly = name === "get_best_score_ranking" || name === "get_first_try_ranking";
    ok(readOnly, "ランキングモックは既存の読み取り専用RPCだけを許可");
    if (!readOnly) {
      await route.abort();
      return;
    }
    const body = route.request().postDataJSON();
    ok(
      body.p_game_slug === "tomatoku_competition_v1",
      "ランキング取得は新世代slugだけを使う"
    );
    ok(body.p_limit === 30, "結果ランキングは上位30名を取得");
    if (rankingHold) await rankingHold;
    await route.fulfill({
      status: rankingHttpFailure ? 503 : 200,
      contentType: "application/json",
      body: "[]",
    });
  });

  await page.route("**/functions/v1/tomatoku-competition", async (route) => {
    competitionRequests++;
    const body = route.request().postDataJSON();
    let responseBody;
    if (body.action === "prepare") {
      responseBody = {
        accepted: true,
        runToken: "e2e-server-run",
      };
    } else if (body.action === "begin") {
      responseBody = { accepted: true, stageIds: officialStageIds };
    } else if (body.action === "finish") {
      submitRequests++;
      finishBodies.push(JSON.stringify(body));
      if(finishFailure){await route.fulfill({status:503,contentType:"application/json",body:"{}"});return;}
      const verified = validateTranscript({
        stages: officialStages,
        transcript: body.transcript,
        elapsedMs: body.elapsedMs,
      });
      ok(verified.accepted === true, "操作記録をサーバー規則で再現");
      responseBody = {
        accepted: true,
        under_review: false,
        score: verified.score,
        result_first_score: verified.score,
        result_best_score: verified.score,
        result_play_count: 1,
        is_first_play: true,
        is_new_best: true,
      };
    } else {
      await route.fulfill({ status: 400, contentType: "application/json", body: "{}" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(responseBody),
    });
  });

  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "networkidle" });

  ok(await page.isVisible("#screen-home"), "ホーム表示");
  ok(await page.isVisible("#start-official-btn"), "公式開始ボタン");
  ok(await page.isVisible("#start-practice-btn"), "練習開始ボタン");
  ok(
    (await page.locator("#home-ranking").count()) === 0,
    "ホームにランキング一覧を表示しない"
  );
  ok(rpcRequests === 0, "ホームではランキングを取得しない");
  ok(
    await page.evaluate(() => !document.body.innerText.includes("84")),
    "利用者向け画面に問題群の総数を表示しない"
  );
  ok(
    (await page.textContent("#name-privacy")).includes("本名"),
    "個人情報を入力しない注意"
  );
  ok(
    (await page.textContent("#name-privacy")).includes("操作記録"),
    "公式で送る操作記録を開始前に説明"
  );
  ok(
    (await page.getAttribute("#player-name", "aria-describedby")) === "name-privacy",
    "名前欄と保存説明を関連付け"
  );
  ok(
    (await page.getAttribute("#lab-link", "rel")).includes("noopener"),
    "外部リンクnoopener"
  );
  ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    ),
    "320pxで横スクロールなし"
  );
  ok(
    (await page.getAttribute("#sound-toggle", "aria-checked")) === "true" &&
      (await page.textContent("#sound-toggle-label")).trim() === "あり",
    "効果音は初回あり"
  );
  await page.click("#sound-toggle");
  ok(
    (await page.getAttribute("#sound-toggle", "aria-checked")) === "false" &&
      (await page.textContent("#sound-toggle-label")).trim() === "なし",
    "効果音を任意でなしに変更"
  );
  ok(
    (await page.evaluate(() => localStorage.getItem("tomatoku.soundEnabled"))) ===
      "false",
    "効果音の選択を端末へ保存"
  );
  await page.click("#sound-toggle");
  ok(
    (await page.getAttribute("#sound-toggle", "aria-checked")) === "true",
    "効果音をありへ戻せる"
  );

  ok(await page.inputValue("#sound-volume") === "100", "初回音量は旧基準と同じ100%");
  await page.locator("#sound-volume").focus();
  await page.locator("#sound-volume").press("Home");
  ok(await page.evaluate(() => localStorage.getItem("tomatoku.soundVolume")) === "0", "音量0を保存");
  await page.reload({ waitUntil: "networkidle" });
  ok(await page.inputValue("#sound-volume") === "0", "再読込後も音量0");
  ok((await page.textContent("#sound-volume-value")).trim() === "0%", "表示値も音量0");
  await page.click("#sound-toggle");
  await page.reload({ waitUntil: "networkidle" });
  ok(await page.getAttribute("#sound-toggle", "aria-checked") === "false", "保存OFFを再読込で保持");
  await page.locator("#sound-volume").evaluate((input) => { input.value = "50"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  ok(await page.getAttribute("#sound-toggle", "aria-checked") === "false", "slider変更だけではONにしない");
  await page.click("#sound-toggle");

  for (const viewport of [{ width: 320, height: 568 }, { width: 402, height: 700 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    const placement = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const home = box("#screen-home");
      const label = box('label[for="language-select"]');
      const picker = box("#language-select");
      const recovery = box(".result-recovery");
      return label.left >= home.left && label.left <= home.left + 1 &&
        picker.top <= home.top + 1 && picker.left >= label.right &&
        picker.right <= home.right + 1 && picker.height >= 44 &&
        recovery.top >= picker.bottom;
    });
    ok(placement, "ホーム左上の言語選択が他の要素に重ならない " + viewport.width);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  const beforeLanguageRequests = competitionRequests;
  for (const id of ['ja','en','es','pt-BR','zh-Hans','fr','de','ko','ru','it','zh-Hant','id','tr','vi','th']) {
    await page.selectOption("#language-select", id);
    ok(await page.getAttribute("html","lang") === id, "表示言語 " + id);
    ok(await page.evaluate(() => localStorage.getItem("tomatoku.language.v1")) === id, "言語保存 " + id);
    ok((await page.textContent("#start-official-btn")).trim().length > 0, "開始本文 " + id);
    ok(await page.$eval("#language-select",element=>element.getBoundingClientRect().height>=44), "言語選択のタップ領域 " + id);
    ok(await page.$eval("#start-official-btn",element=>element.scrollWidth<=element.clientWidth+1), "長い開始文の横欠けなし " + id);
  }
  ok(competitionRequests === beforeLanguageRequests, "言語変更でプレイ発行しない");
  await page.selectOption("#language-select", "en");
  await page.reload({ waitUntil: "networkidle" });
  ok(await page.getAttribute("html","lang") === "en", "保存選択はブラウザjaより優先");
  ok((await page.textContent("#howto-btn")).trim() === "How to play", "英語本文");
  await page.selectOption("#language-select", "ja");

  await page.click("#howto-btn");
  await page.waitForSelector("#howto-modal.open");
  ok(
    await page.$eval(
      "#howto-modal .modal-close",
      (element) =>
        element.getBoundingClientRect().width >= 44 &&
        element.getBoundingClientRect().height >= 44
    ),
    "モーダル閉じる操作は44px以上"
  );
  await page.waitForFunction(() =>
    document
      .querySelector("#howto-modal")
      .contains(document.activeElement)
  );
  ok(
    await page.evaluate(() =>
      document.querySelector("#howto-modal").contains(document.activeElement)
    ),
    "モーダル内へフォーカス移動"
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => !document.querySelector("#howto-modal").classList.contains("open")
  );
  await page.waitForFunction(() => document.activeElement?.id === "howto-btn");
  ok(true, "閉じた後に起点へフォーカス復帰");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.click("#howto-btn");
  const animationDuration = await page.$eval(
    "#howto-modal .modal-card",
    (element) => getComputedStyle(element).animationDuration
  );
  ok(
    Number.parseFloat(animationDuration) <= 0.001,
    `動きを減らす設定 (${animationDuration})`
  );
  await page.keyboard.press("Escape");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await page.click("#tutorial-btn");
  await page.waitForSelector("#tutorial-modal.open");
  const tutorialAreas = await page.$$eval("#tutorial-board .tcell", (cells) => {
    const labels = ["A", "B", "C", "D"];
    return {
      cellCount: cells.length,
      areaCounts: Object.fromEntries(
        labels.map((label) => [
          label,
          cells.filter((cell) => cell.classList.contains(`area-${label}`)).length,
        ])
      ),
      areaColors: labels.map((label) => {
        const cell = cells.find((candidate) =>
          candidate.classList.contains(`area-${label}`)
        );
        return getComputedStyle(cell).backgroundColor;
      }),
    };
  });
  ok(tutorialAreas.cellCount === 16, "チュートリアルは16マス");
  ok(
    Object.values(tutorialAreas.areaCounts).every((count) => count === 4),
    `チュートリアルはA〜D各4マス (${JSON.stringify(tutorialAreas.areaCounts)})`
  );
  ok(
    new Set(tutorialAreas.areaColors).size === 4,
    `チュートリアルの4エリアを別の色で表示 (${tutorialAreas.areaColors.join(", ")})`
  );
  const tutorialMarkerLayout = await page.$eval(
    "#tutorial-board .tcell",
    (cell) => {
      cell.classList.add("filled", "mark-ok");
      const tomato = cell.querySelector(".tomato");
      const marker = cell.querySelector(".tmark");
      const tomatoRect = tomato.getBoundingClientRect();
      const markerRect = marker.getBoundingClientRect();
      const result = {
        markerFontSize: Number.parseFloat(getComputedStyle(marker).fontSize),
        tomatoFontSize: Number.parseFloat(getComputedStyle(cell).fontSize),
        centerDifferenceX: Math.abs(
          markerRect.left + markerRect.width / 2 -
            (tomatoRect.left + tomatoRect.width / 2)
        ),
        centerDifferenceY: Math.abs(
          markerRect.top + markerRect.height / 2 -
            (tomatoRect.top + tomatoRect.height / 2)
        ),
        okContent: getComputedStyle(marker, "::after").content,
      };
      cell.classList.remove("mark-ok");
      cell.classList.add("mark-bad");
      result.badContent = getComputedStyle(marker, "::after").content;
      cell.classList.remove("filled", "mark-bad");
      return result;
    }
  );
  ok(
    tutorialMarkerLayout.markerFontSize >= tutorialMarkerLayout.tomatoFontSize,
    "チュートリアルの✓／✗はトマト以上の大きさ"
  );
  ok(
    tutorialMarkerLayout.centerDifferenceX <= 2 &&
      tutorialMarkerLayout.centerDifferenceY <= 2,
    "チュートリアルの✓／✗をトマト中央に重ねる"
  );
  ok(tutorialMarkerLayout.okContent.includes("✓"), "正解は✓で表示");
  ok(tutorialMarkerLayout.badContent.includes("✗"), "不正解は✗で表示");
  await page.waitForTimeout(3000);
  ok(
    (await page.textContent("#tutorial-caption")).includes("4×4"),
    "0.5倍速では3秒後も導入説明を表示"
  );
  ok(
    (await page.locator("#tutorial-board .tcell.filled").count()) === 0,
    "0.5倍速では3秒後も最初のトマトを置かない"
  );
  ok(
    (await page.$eval("#tutorial-bar", (element) => element.style.width)) === "0%",
    "0.5倍速では3秒後の進捗は0%"
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => !document.querySelector("#tutorial-modal").classList.contains("open")
  );

  await page.fill("#player-name", "IME確認");
  const beforeImeRequests = competitionRequests;
  const imeDiagnostic = await page.locator("#player-name").evaluate(input => {
    const event = new KeyboardEvent("keydown", {key:"Enter",code:"Enter",keyCode:229,which:229,isComposing:false,bubbles:true,cancelable:true});
    const constructedKeyCode = event.keyCode;
    // WebKit may ignore this deprecated constructor option. Model the actual
    // Safari IME guard value explicitly; this is not a real-device IME test.
    Object.defineProperty(event,"keyCode",{get:()=>229});
    Object.defineProperty(event,"which",{get:()=>229});
    input.dispatchEvent(event);
    return {constructedKeyCode,deliveredKeyCode:event.keyCode,isComposing:event.isComposing,inputDisabled:input.disabled,value:input.value,busy:document.querySelector("#home-card").getAttribute("aria-busy")};
  });
  console.log("IME event diagnostic", JSON.stringify(imeDiagnostic));
  ok(imeDiagnostic.deliveredKeyCode===229 && imeDiagnostic.isComposing===false, "IME終端イベント229を実handlerへ渡す");
  ok(!imeDiagnostic.inputDisabled && imeDiagnostic.busy==="false", "IME終端で準備状態にしない");
  if(imeDiagnostic.inputDisabled || imeDiagnostic.busy!=="false") throw new Error("IME unexpectedly prepared a play: "+JSON.stringify(imeDiagnostic));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  ok(competitionRequests === beforeImeRequests && await page.isVisible("#screen-home") && await page.locator("#player-name").isEnabled() && await page.locator("#start-official-btn").isEnabled() && await page.locator("#home-card").getAttribute("aria-busy")==="false", "Safari IME終端Enterで開始しない");
  const beforeDraftLanguageRequests = competitionRequests;
  await page.fill("#player-name", "草稿 Draft");
  await page.selectOption("#language-select", "en");
  ok(await page.inputValue("#player-name") === "草稿 Draft", "言語変更で名前草稿を変えない");
  ok(competitionRequests === beforeDraftLanguageRequests, "言語変更でプレイを発行しない");
  await page.selectOption("#language-select", "ja");

  await page.fill("#player-name", "テスター");

  let releasePracticeBank;
  await page.route("**/generated/variable-stage-bank-v2.json", async (route) => {
    await new Promise((resolve) => {
      releasePracticeBank = resolve;
    });
    await route.continue();
  });
  await page.click("#start-practice-btn");
  await page.waitForSelector("#start-preparing:not([hidden])");
  ok(
    await page.$eval("#howto-btn", (element) => element.disabled),
    "練習準備中は別操作を無効化"
  );
  for (let attempt = 0; attempt < 100 && !releasePracticeBank; attempt++) {
    await page.waitForTimeout(10);
  }
  ok(typeof releasePracticeBank === "function", "練習bank取得を遅延できる");
  await page.click("#cancel-start-btn");
  releasePracticeBank();
  await page.waitForFunction(() => document.querySelector("#start-preparing")?.hidden);
  await page.waitForTimeout(150);
  ok(await page.isVisible("#screen-home"), "練習準備を中止してホームを維持");
  ok(!(await page.isVisible("#screen-countdown")), "中止した古い要求は開始しない");
  await page.unroute("**/generated/variable-stage-bank-v2.json");

  await page.click("#start-official-btn");
  await page.waitForSelector("#screen-countdown.active");
  ok((await page.textContent("#countdown-value")).trim() === "3", "3から開始");
  const countdownNumberFontSize = await page.$eval(
    "#countdown-value",
    (element) => Number.parseFloat(getComputedStyle(element).fontSize)
  );
  ok((await page.textContent("#countdown-mode")).includes("公式"), "公式表示");
  ok(!(await page.isVisible("#screen-game")), "カウントダウン中は盤面非表示");
  const beforeForbiddenSwitch = competitionRequests;
  ok(await page.isDisabled("#language-select"), "進行中の言語選択は無効");
  await page.locator("#language-select").evaluate(select => {select.value="en";select.dispatchEvent(new Event("change",{bubbles:true}));});
  ok(await page.getAttribute("html","lang") === "ja", "進行中の変更要求は保留");
  ok(competitionRequests === beforeForbiddenSwitch, "変更要求で問題/送信を再発行しない");


  await page.waitForFunction(
    () => document.querySelector("#countdown-value")?.textContent.trim() === "スタート"
  );
  const countdownStartLayout = await page.$eval("#countdown-value", (element) => ({
    fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
    fits: element.scrollWidth <= element.clientWidth,
    hasLabelClass: element.classList.contains("is-start-label"),
  }));
  ok(countdownStartLayout.hasLabelClass, "スタート専用の文字サイズを適用");
  ok(countdownStartLayout.fontSize < countdownNumberFontSize, "スタートを円内に合う大きさへ調整");
  ok(countdownStartLayout.fits, "スタートの4文字が円からはみ出さない");

  await waitForPlaying(page);
  ok(
    await page.evaluate(
      () =>
        document.querySelector("#quit-btn").getBoundingClientRect().bottom <=
        window.innerHeight + 1
    ),
    "320×568の初期表示にホーム操作まで収まる"
  );

  const firstSolution = solveBoard(await getRegions(page))[0];
  const fastFirst = page.locator("#board .cell").nth(firstSolution[0]);
  const fastSecond = page
    .locator("#board .cell")
    .nth(N + firstSolution[1]);
  await fastFirst.tap();
  await page.waitForTimeout(80);
  await fastSecond.tap();
  ok(await page.evaluate(() => {
    const board=document.querySelector("#board"), cell=board.firstElementChild;
    const before=board.innerHTML, time=document.querySelector("#hud-time").textContent;
    const select=document.querySelector("#language-select");
    select.value="fr"; select.dispatchEvent(new Event("change",{bubbles:true}));
    return board.firstElementChild===cell && board.innerHTML===before && document.querySelector("#hud-time").textContent===time && document.documentElement.lang==="ja";
  }), "プレイ途中の言語要求で配置/盤面/時間をリセットしない");

  ok(
    await page.evaluate(
      ([firstCol, secondCol]) => {
        const boardCells = document.querySelectorAll("#board .cell");
        return (
          boardCells[firstCol].classList.contains("filled") &&
          boardCells[5 + secondCol].classList.contains("filled")
        );
      },
      [firstSolution[0], firstSolution[1]]
    ),
    "100ms未満の連続タップを両方受け付ける"
  );
  await clickCell(page, 0, firstSolution[0]);
  await clickCell(page, 1, firstSolution[1]);

  await clickCell(page, 0, firstSolution[0]);
  const otherCol = firstSolution[0] === 0 ? 2 : 0;
  await clickCell(page, 0, otherCol);
  ok(
    (await page.textContent("#game-status")).includes("同じ行"),
    "誤タップ理由を表示"
  );
  await clickCell(page, 0, firstSolution[0]);

  const ids = [];
  const difficulties = [];
  for (let stageIndex = 0; stageIndex < 3; stageIndex++) {
    ids.push(await page.getAttribute("#board", "data-stage-id"));
    difficulties.push(
      Number(await page.getAttribute("#board", "data-difficulty"))
    );
    ok(
      (await page.getAttribute("#board", "data-mode")) === "official",
      `ステージ${stageIndex + 1}は公式モード`
    );
    await solveCurrentStage(page);
    if (stageIndex < 2) {
      await page.waitForFunction(
        (nextStageNumber) => {
          const board = document.querySelector("#board");
          const firstCell = board?.querySelector(".cell");
          return (
            document.querySelector("#hud-stage")?.textContent ===
              `${nextStageNumber}/3` &&
            document.querySelector("#screen-game")?.classList.contains("active") &&
            firstCell &&
            !firstCell.disabled
          );
        },
        stageIndex + 2,
        { timeout: 6000 }
      );
    }
  }
  ok(ids.every((id) => /^STG-[0-9a-f]{8}$/.test(id)), "公式は完成バンクから出題");
  ok(new Set(ids).size === 3, "公式3問のIDは重複なし");
  ok(
    JSON.stringify(difficulties) === JSON.stringify([1, 2, 3]),
    "公式は難易度1→2→3"
  );
  ok(
    (await page.getAttribute("#board", "data-stage-bank-fallback")) === "false",
    "公式は別問題へのfallbackなし"
  );

  await page.waitForSelector("#screen-result.active", { timeout: 5000 });
  ok((await page.textContent("#result-mode")).includes("公式"), "公式結果表示");
  ok(
    /^\d+\.\d{2}$/.test((await page.textContent("#result-score")).trim()),
    "補正タイム小数2桁"
  );
  ok(
    /^\d+:\d{2}\.\d$/.test((await page.textContent("#result-time")).trim()),
    "結果画面には実時間を残す"
  );
  ok(
    (await page.locator("#result-stage-times li").count()) === 3,
    "ステージ別時間3件"
  );
  await page.waitForFunction(() =>
    document.querySelector("#submit-state")?.textContent.includes("ランキングへ登録しました")
  );
  ok(
    (await page.textContent("#submit-state")).includes("ベスト "),
    "公式結果のランキング登録表示"
  );
  await page.waitForFunction(() =>
    document
      .querySelector("#result-ranking")
      ?.textContent.includes("まだランキングがありません")
  );
  ok(await page.isVisible("#result-ranking"), "結果画面下部にランキングを表示");
  ok(
    (await page.locator("#result-ranking .rank-row").count()) <= 30,
    "結果ランキングは上位30名まで"
  );
  ok(await page.isVisible("#result-detail-ranking-link"), "詳細ランキングを表示");
  ok(submitRequests === 1, "公式1プレイの送信リクエスト1件");
  ok(competitionRequests === 3, "公式prepare・begin・finishの3件");
  ok(rpcRequests === 1, "ランキング取得は結果画面の1件だけ");

  await page.click("#result-share-btn");
  await page.waitForFunction(() => Boolean(window.__lastShareData?.text));
  const resultShareText = await page.evaluate(
    () => window.__lastShareData.text
  );
  const resultShareLines = resultShareText.split("\n");
  ok(resultShareLines.length === 4, "公式結果のシェア文は本文3行と正式タグ1行");
  ok(resultShareLines[3] === "#トマトオク #ゲーム制作", "公式結果は正式な2タグだけを最後に表示");
  ok(
    /^トマトオク 公式モードで補正タイム\d+\.\d{2}秒！$/.test(
      resultShareLines[0]
    ),
    "公式結果の補正タイム末尾は全角！"
  );
  ok(
    /^誤タップ\d+ \/ ヒント\d+$/.test(resultShareLines[1]),
    "公式結果のシェア文は誤タップとヒントを表示"
  );
  ok(!resultShareText.includes("実時間"), "公式結果のシェア文に実時間を含めない");
  ok(
    resultShareLines[2] === "https://chameleonjp-lab.github.io/tomatooku/",
    "公式結果のシェア文3行目にゲームURL"
  );

  await page.click("#home-btn");
  await page.waitForSelector("#screen-home.active");

  const playerNameLabel = page.locator('label[for="player-name"]');
  ok((await playerNameLabel.textContent()).trim() === "プレイヤー名（任意）", "名前が任意であることを日本語で表示");
  await page.selectOption("#language-select", "en");
  ok((await playerNameLabel.textContent()).trim() === "Player name (optional)", "名前が任意であることを英語でも表示");
  await page.selectOption("#language-select", "ja");
  ok((await playerNameLabel.textContent()).trim() === "プレイヤー名（任意）", "名前ラベルを日本語へ戻す");
  const savedName = await page.inputValue("#player-name");
  ok(savedName === "テスター", "名前付き公式の保存名がホームで復元される");
  await page.fill("#player-name", "");
  const beforePracticeStarts = countedStarts.length;
  ok(beforePracticeStarts > 0, "名前付き公式モードの開始を計測");
  const beforePracticeSubmissions = submitRequests;
  const beforePracticeCompetition = competitionRequests;
  await page.click("#start-practice-btn");
  await page.waitForSelector("#screen-countdown.active");
  ok((await page.textContent("#countdown-mode")).includes("ランダム"), "空欄で練習を開始");
  await waitForPlaying(page);
  ok(
    (await page.getAttribute("#board", "data-mode")) === "practice",
    "練習データ属性"
  );

  rankingHttpFailure = true;
  let releasePracticeRanking;
  rankingHold = new Promise(resolve => { releasePracticeRanking = resolve; });
  for (let stageIndex=0; stageIndex<3; stageIndex++) {
    await solveCurrentStage(page);
    if (stageIndex<2) await page.waitForFunction(next => document.querySelector("#hud-stage")?.textContent===next+"/3" && document.querySelector("#screen-game")?.classList.contains("active") && document.querySelector("#board .cell") && !document.querySelector("#board .cell").disabled,stageIndex+2,{timeout:6000});
  }
  await page.waitForSelector("#screen-result.active");
  await page.waitForFunction(() => document.querySelector("#result-ranking")?.textContent.includes("読み込み中"));
  ok(await page.isVisible("#result-detail-ranking-link"), "練習結果も公式ランキング詳細へ移動できる");
  ok((await page.getAttribute("#result-detail-ranking-link","href")).endsWith("ranking.html?game=tomatoku_competition_v1"), "練習の閲覧先は既存公式詳細slug");
  rankingHold = null; releasePracticeRanking();
  await page.waitForSelector("#result-ranking button");
  ok((await page.textContent("#result-ranking")).includes("読み込めません"), "練習結果でも取得失敗を表示");
  rankingHttpFailure = false;
  await page.click("#result-ranking button");
  await page.waitForFunction(() => document.querySelector("#result-ranking")?.textContent.includes("まだランキングがありません"));
  ok((await page.textContent("#submit-state")).includes("ランキング対象外"), "練習を公式登録扱いにしない");
  ok(submitRequests===beforePracticeSubmissions && competitionRequests===beforePracticeCompetition, "閲覧/失敗/再試行で練習結果を送信しない");
  await page.click("#again-btn");
  await waitForPlaying(page);
  ok((await page.getAttribute("#board", "data-mode")) === "practice", "再挑戦も練習モードのまま");
  ok(submitRequests === beforePracticeSubmissions && competitionRequests === beforePracticeCompetition, "練習の開始から再挑戦まで公式準備・開始・送信なし");
  await page.evaluate(() => { window.confirm = () => true; });
  await page.click("#quit-btn");
  await page.waitForSelector("#screen-home.active");
  ok(await page.isVisible("#screen-home"), "練習からホームへ戻れる");
  ok(countedStarts.length === beforePracticeStarts, "練習は開始回数に含めない");
  ok(await page.inputValue("#player-name") === savedName, "無名練習・再挑戦で保存名を消さない");
  // Real final-clear -> failed finish -> page reload -> explicit same-body retry.
  finishFailure=true;
  await page.click("#start-official-btn"); await waitForPlaying(page);
  for(let stageIndex=0;stageIndex<3;stageIndex++){
    await solveCurrentStage(page);
    if(stageIndex<2) await page.waitForFunction(next => document.querySelector("#hud-stage")?.textContent===next+"/3" && document.querySelector("#screen-game")?.classList.contains("active") && document.querySelector("#board .cell") && !document.querySelector("#board .cell").disabled,stageIndex+2,{timeout:6000});
  }
  await page.waitForSelector("#screen-result.active");
  await page.waitForFunction(()=>document.querySelector("#submit-state")?.textContent.includes("この端末に保存済み") && document.querySelector("#submit-state button"));
  const failedBody=finishBodies.at(-1), failedCount=submitRequests;
  const failedScore=await page.textContent("#result-score");
  await page.reload({waitUntil:"networkidle"});
  await page.locator(".result-recovery summary").click();
  await page.waitForSelector("#saved-results button");
  ok(submitRequests===failedCount,"再読込復元は自動再送しない");
  ok((await page.textContent("#saved-results")).includes(failedScore),"確定結果を再読込後も復元");
  await page.fill("#player-name","別の現在名");
  finishFailure=false;
  await page.locator("#saved-results button").click();
  await page.waitForFunction(()=>document.querySelectorAll("#saved-results button").length===0);
  ok(submitRequests===failedCount+1,"復元結果を本人操作で1回再送");
  ok(finishBodies.at(-1)===failedBody,"名前変更/再読込後も同token/同記録/同elapsed");
  await page.reload({waitUntil:"networkidle"});
  await page.locator(".result-recovery summary").click();
  await page.waitForSelector("#saved-results article");
  ok((await page.locator("#saved-results button").count())===0,"受領保存後は再読込しても再送操作なし");
  ok(submitRequests===failedCount+1,"受領済み結果は再送されない");
  await page.locator(".result-recovery summary").click();
  const beforeGuestStarts = countedStarts.length;
  const beforeGuestCompetition = competitionRequests;
  const beforeGuestSubmissions = submitRequests;
  const beforeGuestResults = await page.locator("#saved-results article").count();
  await page.fill("#player-name", "");
  await page.click("#start-official-btn");
  await waitForPlaying(page);
  const guestStageIds = [];
  for (let index = 0; index < 3; index++) {
    await page.waitForFunction(stageNumber =>
      document.querySelector("#hud-stage").textContent === stageNumber + "/3" &&
      document.querySelector("#board .cell")?.disabled === false, index + 1);
    guestStageIds.push(await page.getAttribute("#board", "data-stage-id"));
    await solveCurrentStage(page);
  }
  ok(competitionDraw.decks.some(deck => deck.slots.some(slot =>
    slot.slice(0, 3).every((id, index) => id === guestStageIds[index]))),
    "名前なし公式モードでも承認済みの公式3問組を出題");
  await page.waitForSelector("#screen-result.active");
  ok(await page.textContent("#result-mode") === "公式モード", "名前なしでも公式モードの結果を表示");
  ok((await page.textContent("#submit-state")).includes("ランキングに公開されません"), "名前なしの結果にランキング対象外の案内を表示");
  ok(await page.locator("#submit-state button").count() === 0, "名前なしの結果に再送ボタンを出さない");
  // Simulate a later stored name change in another tab. This run must stay anonymous.
  await page.evaluate(() => {
    localStorage.setItem("tomatoku.playerName", "別タブの名前");
    window.confirm = () => true;
  });
  await page.click("#again-btn");
  await waitForPlaying(page);
  ok(await page.getAttribute("#board", "data-mode") === "official", "再挑戦も名前なし公式モードを維持");
  await page.click("#quit-btn");
  await page.waitForSelector("#screen-home.active");
  await page.fill("#player-name", "  \u3000\u200B");
  await page.click("#start-official-btn");
  await waitForPlaying(page);
  ok(await page.getAttribute("#board", "data-mode") === "official", "空白と不可視文字だけでも公式モードが始まる");
  ok(submitRequests === beforeGuestSubmissions && competitionRequests === beforeGuestCompetition,
    "名前なし公式は競技番号の発行・開始・送信を行わない");
  ok(await page.locator("#saved-results article").count() === beforeGuestResults, "名前なしの結果を送信待ちに残さない");

  await page.waitForFunction(async expected => await window.getTestPlayStartCount() >= expected, beforeGuestStarts + 3, { timeout: 4000 }).catch(() => {});
  ok(countedStarts.length === beforeGuestStarts + 3 && countedStarts.every(slug => slug === "tomatoku_competition_v1"),
    `空欄の完走・再挑戦・空白のみの開始を各1回計測（実測: ${countedStarts.length - beforeGuestStarts}）`);
  const isolated=await page.evaluate(async()=>{
    const {createIndexedResultStorage,createResultOutbox}=await import('./src/result-outbox.js');
    const storage=createIndexedResultStorage();
    // Preserve rather than overwrite malformed entries; no score request is involved.
    await storage.mutate('mock-corrupt',()=>({id:'mock-corrupt',schema:999}));
    const q=createResultOutbox({storage});const report=await q.list();
    return report.quarantined===1 && (await storage.all()).some(r=>r.id==='mock-corrupt'&&r.schema===999);
  });
  ok(isolated,"実IndexedDBの破損レコードを無削除で隔離");
  ok(pageErrors.length === 0, `未捕捉エラーなし (${pageErrors.join("; ")})`);

  await browser.close();
  server.close();

  console.log(`\n==== E2E RESULT: PASS=${pass} FAIL=${fail} ====`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
