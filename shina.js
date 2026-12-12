// Шина (titanshina.ua) — Playwright-версия.
// ВАЖНО (проверено наблюдением и локальным прогоном):
//   - страница сама перезагружается каждые 300 мс и ДОВОДИТ step до 12 за ~80 секунд;
//   - ручные reload'ы ЗАБРАСЫВАЮТ серверный step обратно (10 -> 2 -> 3) — их НЕЛЬЗЯ делать.
const { chromium } = require("playwright");

const TG_TOKEN = process.env.TELEGRAM_TOKEN;
const TG_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

function sendTelegram(message) {
  if (!TG_TOKEN || !TG_CHAT_ID) {
    console.log(">>> Нет ключей Telegram — уведомление не отправлено");
    return;
  }
  fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: TG_CHAT_ID, text: message }),
  }).catch(() => {});
}

const WARMUP_URL = "https://titanshina.ua/test/?tyres=1";
const MAIN_URL = "https://titanshina.ua/test/";
const TIMEOUT_MS = 30 * 60 * 1000; // 30 минут запаса: обычно ~80 секунд
const POLL_INTERVAL_MS = 1000;

function isSuccess(html) {
  return (
    html.includes("Статус загрузки: Запрещено") &&
    html.includes("step: 12") &&
    html.includes("Загрузка завершена")
  );
}

function extractStep(html) {
  const m = html.match(/step:\s*(\d+)/);
  return m ? m[1] : null;
}

async function safeContent(page) {
  for (let i = 0; i < 3; i++) {
    try {
      return await page.content();
    } catch (_) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return "";
}

async function monitor(page) {
  console.log(`Переход: ${MAIN_URL}`);
  try {
    const resp = await page.goto(MAIN_URL, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    console.log(`goto status: ${resp ? resp.status() : "n/a"}`);
    await waitForCfChallenge(page);
  } catch (e) {
    console.log("Не удалось открыть страницу:", e.message.split("\n")[0]);
    return false;
  }

  const start = Date.now();
  let lastStep = null;
  let lastDiag = 0;

  // Никаких ручных reload — только наблюдение за авто-reload страницы (каждые 300 мс).
  while (Date.now() - start < TIMEOUT_MS) {
    const html = await safeContent(page);

    const step = extractStep(html);
    if (step !== lastStep) {
      console.log(`[${Math.round((Date.now() - start) / 1000)}s] step=${step}`);
      lastStep = step;
    }

    // Диагностика: раз в 60 секунд — что реально видит браузер (Cloudflare и т.п.)
    if (Date.now() - lastDiag >= 60000) {
      lastDiag = Date.now();
      const title = await page.title().catch(() => "?");
      const snippet = (html || "").replace(/\s+/g, " ").slice(0, 250);
      console.log(
        `[DIAG ${Math.round((Date.now() - start) / 1000)}s] url=${page.url()} title="${title}" len=${(html || "").length} snippet=${JSON.stringify(snippet)}`,
      );
    }

    if (isSuccess(html)) {
      console.log("\n✅ ГОТОВО!");
      return true;
    }

    await page.waitForTimeout(POLL_INTERVAL_MS);
  }

  console.log("❌ Timeout reached");
  return false;
}

// Cloudflare: headless-браузер получает вечный челлендж "Just a moment..." /
// "Трохи зачекайте..." (проверено на раннере: не решался 30 минут).
// Запускаем headed Chrome (на раннере под xvfb) + антидетект, распознаём
// обе языковые верзии заголовка, один раз диагностируем структуру челленджа
// и пробуем кликнуть интерактивный виджет, если он есть.
const CF_TITLE_RE = /just a moment|трохи зачекайте|зачекайте|moment/i;

async function waitForCfChallenge(page, maxMs = 60000) {
  const deadline = Date.now() + maxMs;
  let dumped = false;
  let clicked = false;
  for (;;) {
    const title = await page.title().catch(() => "");
    if (!CF_TITLE_RE.test(title)) {
      console.log(`Капча Cloudflare не мешает (title="${title}")`);
      return true;
    }

    if (!dumped) {
      dumped = true;
      try {
        const info = await page.evaluate(() => {
          const iframes = [...document.querySelectorAll("iframe")].map((f) =>
            (f.src || "(no src)").slice(0, 150),
          );
          return {
            iframes,
            hasStage: !!document.querySelector("#challenge-stage"),
            hasCheckbox: !!document.querySelector('input[type="checkbox"]'),
            bodyLen: document.body ? document.body.innerHTML.length : 0,
          };
        });
        console.log(`[CF] структура челленджа: ${JSON.stringify(info)}`);
      } catch (e) {
        console.log("[CF] диагностика не удалась:", e.message.split("\n")[0]);
      }
    }

    if (!clicked) {
      // 1. Клик внутри фрейма challenges.cloudflare.com (Turnstile)
      for (const frame of page.frames()) {
        if (frame.url().includes("challenges.cloudflare.com")) {
          console.log(`[CF] фрейм челленджа: ${frame.url().slice(0, 120)}`);
          try {
            await frame
              .locator('input[type="checkbox"], label, button')
              .first()
              .click({ timeout: 2000 });
            clicked = true;
            console.log("[CF] клик по виджету выполнен");
          } catch (e) {
            console.log(
              "[CF] клик во фрейме не удался:",
              e.message.split("\n")[0],
            );
          }
        }
      }
      // 2. Клик по области #challenge-stage
      if (!clicked) {
        try {
          await page.locator("#challenge-stage").click({
            timeout: 1500,
            force: true,
          });
          clicked = true;
          console.log("[CF] клик по challenge-stage выполнен");
        } catch (_) {
          /* области нет — не страшно */
        }
      }
    }

    if (Date.now() >= deadline) {
      console.log("⚠️ Капча Cloudflare не решилась за отведённое время");
      return false;
    }
    await page.waitForTimeout(2000);
  }
}

(async () => {
  console.log('>>> ЗАПУСК "ШИНА" (Playwright)...');
  sendTelegram("▶️ Шина: запуск (Playwright)");

  const browser = await chromium.launch({
    channel: "chrome",
    headless: false,
    args: ["--disable-blink-features=AutomationControlled"],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 1080 },
    locale: "uk-UA",
    timezoneId: "Europe/Kyiv",
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    if (!window.chrome) window.chrome = { runtime: {} };
    Object.defineProperty(navigator, "languages", {
      get: () => ["uk-UA", "uk", "en-US", "en"],
    });
  });
  const page = await context.newPage();

  try {
    // Разогрев: открыть ?tyres=1 и подождать. Без перезагрузок.
    console.log(`Разогрев: ${WARMUP_URL}`);
    try {
      await page.goto(WARMUP_URL, {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });
      await waitForCfChallenge(page);
      await page.waitForTimeout(2000);
    } catch (e) {
      console.log("Разогрев не удался (продолжаем):", e.message.split("\n")[0]);
    }

    const success = await monitor(page);

    if (success) {
      sendTelegram("✅ Шина: ГОТОВО! 'Загрузка завершена' найдена (step 12)");
    } else {
      sendTelegram("❌ Шина: не удалось за 30 минут");
      process.exitCode = 1;
    }
  } catch (e) {
    console.log("❌ Ошибка:", e.message);
    sendTelegram(`⚠️ Шина: критический сбой: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
  }
})();
