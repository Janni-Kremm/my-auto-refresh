// Хлорка (hlorka.ua) — Playwright-версия script.py.
// Порт логики: открыть страницу, ждать надпись "this is end",
// перезагружая страницу и проверяя каждую секунду, максимум 15 минут.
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

const TARGET_URL = "https://hlorka.ua/test/";
const FINAL_TEXT = "this is end";
const MAX_TIME_MS = 15 * 60 * 1000;
const POST_RELOAD_WAIT_MS = 20000; // ждём после перезагрузки, проверяя каждую секунду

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

// Диагностика: запоминаем каждое уникальное состояние страницы, чтобы в логе
// раннера было видно, какие состояния отдаёт сервер (дамп, заглушка ___10_ и т.д.)
const seenStates = new Set();
function logState(html) {
  const norm = (html || "").replace(/\s+/g, " ");
  const head = norm.slice(0, 120);
  if (!seenStates.has(head)) {
    seenStates.add(head);
    console.log(
      `[STATE] len=${(html || "").length} hasEnd=${(html || "").includes(FINAL_TEXT)} ${JSON.stringify(head)}`,
    );
  }
}

async function waitForText(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const html = await safeContent(page);
    logState(html);
    if (html.includes(FINAL_TEXT)) return true;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(1000);
  }
}

(async () => {
  console.log(">>> ЗАПУСК: Хлорка (Playwright)...");
  sendTelegram("▶️ Хлорка: запуск (Playwright)");

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 1080 },
  });

  const start = Date.now();
  let success = false;

  // Лог ответов сервера: статус и cookie (где живёт состояние процесса)
  page.on("response", (r) => {
    if (r.url().includes("hlorka.ua")) {
      const sc = r.headers()["set-cookie"];
      console.log(
        `[RESP] ${r.status()} ${r.url()} set-cookie=${sc ? sc.split(";")[0].slice(0, 70) : "none"}`,
      );
    }
  });

  try {
    await page.goto(TARGET_URL, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await page.waitForTimeout(5000); // как в script.py — даём прогрузиться первый раз

    let attempt = 0;
    while (Date.now() - start < MAX_TIME_MS) {
      attempt += 1;
      const elapsed = Math.round((Date.now() - start) / 1000);
      console.log(`--- Попытка №${attempt} (прошло ${elapsed} сек) ---`);

      // 1. Уже есть на текущей странице?
      if (await waitForText(page, 0)) {
        console.log("!!! НАЙДЕНО (сразу)!");
        success = true;
        break;
      }

      // 2. Перезагрузка (не чаще раза в 20 секунд — ритм script.py,
      //    который подтверждён успешными прогонами на раннере)
      try {
        console.log("Обновляю...");
        await Promise.race([
          page.reload({ waitUntil: "domcontentloaded", timeout: 30000 }),
          page.waitForTimeout(35000),
        ]);
      } catch (e) {
        console.log(
          `Ошибка обновления (не страшно): ${e.message.split("\n")[0]}`,
        );
        try {
          await page.goto(TARGET_URL, {
            waitUntil: "domcontentloaded",
            timeout: 30000,
          });
        } catch (_) {}
      }

      // 3. Ждём прогрузки, проверяя каждую секунду
      console.log("Жду прогрузки и ищу текст...");
      if (await waitForText(page, POST_RELOAD_WAIT_MS)) {
        console.log("!!! НАЙДЕНО (во время ожидания)!");
        success = true;
        break;
      }
    }

    if (success) {
      const msg = `✅ Хлорка: надпись '${FINAL_TEXT}' найдена за ${Math.round((Date.now() - start) / 60000)} мин.`;
      console.log(msg);
      sendTelegram(msg);
    } else {
      console.log("!!! ПРЕВЫШЕНО ВРЕМЯ ОЖИДАНИЯ (15 минут).");
      sendTelegram("❌ Хлорка: за 15 минут надпись так и не появилась.");
      process.exitCode = 1;
    }
  } catch (e) {
    console.log("⚠️ КРИТИЧЕСКИЙ СБОЙ:", e.message);
    sendTelegram(`⚠️ Хлорка: критический сбой: ${e.message}`);
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
  }
})();
