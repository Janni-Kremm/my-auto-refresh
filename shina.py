import time
import os
import sys
import requests
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.common.exceptions import WebDriverException

# Telegram-уведомления (ключи приходят из секретов GitHub Actions)
TG_TOKEN = os.environ.get("TELEGRAM_TOKEN")
TG_CHAT_ID = os.environ.get("TELEGRAM_CHAT_ID")


def send_telegram(message):
    if not TG_TOKEN or not TG_CHAT_ID:
        print(">>> Нет ключей Telegram — уведомление не отправлено")
        return
    url = f"https://api.telegram.org/bot{TG_TOKEN}/sendMessage"
    data = {"chat_id": TG_CHAT_ID, "text": message}
    try:
        requests.post(url, data=data, timeout=15)
    except Exception:
        pass


# НАСТРОЙКИ
WARMUP_URL = "https://titanshina.ua/test/?tyres=1"
MAIN_URL = "https://titanshina.ua/test/"
WARMUP_REFRESH_COUNT = 5
TIMEOUT = 1800          # 30 минут: сервер дважды уходит в долгую обработку (паузы на step 5 и step 10)
POLL_INTERVAL = 1       # секунда между проверками текста
REFRESH_INTERVAL = 15   # принудительное обновление раз в 15 сек (страховка, если JS-reload не отработал)


def create_driver():
    options = Options()

    options.add_argument("--headless=new")
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument("--disable-gpu")
    options.add_argument("--window-size=1920,1080")

    options.add_argument(
        "user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/120.0.0.0 Safari/537.36"
    )

    return webdriver.Chrome(options=options)


def safe_page_source(driver):
    """Страница сама перезагружается каждые 300 мс — чтение может упасть посреди навигации."""
    for _ in range(3):
        try:
            return driver.page_source or ""
        except WebDriverException:
            time.sleep(0.5)
    return ""


def safe_refresh(driver):
    try:
        driver.refresh()
        return True
    except WebDriverException as e:
        print(f"Обновление не удалось (не страшно): {e}")
        return False


def extract_step(html):
    if "step:" in html:
        try:
            return html.split("step:")[1].split("<")[0].strip()
        except Exception:
            return None
    return None


def is_success(html):
    # Проверено на живой странице: все три строки вместе появляются на step 12
    return (
        "Статус загрузки: Запрещено" in html
        and "step: 12" in html
        and "Загрузка завершена" in html
    )


def warmup(driver):
    print(f"Разогрев: {WARMUP_URL}")
    try:
        driver.get(WARMUP_URL)
        time.sleep(3)
    except WebDriverException as e:
        print(f"Разогрев не удался (продолжаем): {e}")
        return

    for i in range(WARMUP_REFRESH_COUNT):
        print(f"Warmup refresh {i + 1}")
        safe_refresh(driver)
        time.sleep(2)


def monitor(driver):
    print(f"Переход: {MAIN_URL}")
    try:
        driver.get(MAIN_URL)
    except WebDriverException as e:
        print(f"Не удалось открыть страницу: {e}")
        return False

    start_time = time.time()
    last_refresh = start_time
    last_step = None

    while time.time() - start_time < TIMEOUT:
        html = safe_page_source(driver)

        step = extract_step(html)
        if step != last_step:
            print(f"[{int(time.time() - start_time)}s] step={step}")
            last_step = step

        if is_success(html):
            print("\n✅ ГОТОВО!")
            return True

        # Страница сама перезагружается каждые 300 мс (JS location.reload) —
        # это и есть основной двигатель step. Периодический refresh — страховка.
        if time.time() - last_refresh >= REFRESH_INTERVAL:
            safe_refresh(driver)
            last_refresh = time.time()

        time.sleep(POLL_INTERVAL)

    print("❌ Timeout reached")
    return False


def main():
    print(">>> ЗАПУСК 'ШИНА'...")
    send_telegram("▶️ Шина: запуск")

    driver = create_driver()

    try:
        warmup(driver)
        success = monitor(driver)

        if success:
            send_telegram("✅ Шина: ГОТОВО! 'Загрузка завершена' найдена (step 12)")
        else:
            send_telegram(f"❌ Шина: не удалось за {TIMEOUT // 60} минут")
            sys.exit(1)

    except Exception as e:
        print("❌ Ошибка:", str(e))
        send_telegram(f"⚠️ Шина: критический сбой: {e}")
        sys.exit(1)

    finally:
        try:
            driver.quit()
        except Exception:
            pass


if __name__ == "__main__":
    main()
