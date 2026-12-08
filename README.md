# Velvet

Локальный прототип персонального общения с вымышленным взрослым персонажем. В M0–M1 ответы и иллюстрации предоставляет MockProvider. Для демо не нужны GPU, аккаунт, API-ключи или сеть после установки зависимостей.

## Быстрый запуск на Windows

1. Установите Python 3.12 x64 и Node.js 22 LTS, затем откройте PowerShell в корне репозитория.
2. Установите зависимости и соберите интерфейс.

   ```powershell
   py -3.12 -m venv .venv
   .venv/Scripts/python.exe -m pip install -r backend/requirements.txt
   npm --prefix frontend ci
   npm --prefix frontend run build
   ```

3. Запустите демо.

   ```powershell
   ./scripts/Start-Velvet.ps1
   ```

   Сервер подберёт свободный loopback-порт, напечатает адрес и откроет браузер. Нажмите **Открыть демо** для знакомства с Алисой или **Создать персонажа** для запуска мастера. Для остановки нажмите Ctrl+C в PowerShell.

Если PowerShell блокирует локальные скрипты, запустите тот же сервер напрямую.

```powershell
$env:PYTHONPATH = Join-Path $PWD 'backend'
.venv/Scripts/python.exe -m velvet --open
```

В версии 0.1.3 раздел «Настройки → Управление движками» настраивает Ollama и ComfyUI из локальных файлов. [Пошаговая проверка на Windows](docs/LOCAL_ACCEPTANCE.md).

## Web и API на Linux / macOS

```sh
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
PYTHONPATH=backend .venv/bin/python -m velvet --open
```

Для разработки с горячей перезагрузкой запустите API на порту 8765 с `VELVET_DEV=1` и отдельно выполните `npm --prefix frontend run dev`. Vite проксирует запросы к API. Для автономной работы API можно запустить без frontend-сборки. Схема OpenAPI доступна по пути `/openapi.json`.

## Что можно проверить в демо

- Создание персонажа вручную, по фото и описанию или с фото. Мастер сохраняет черновик, проверяет возраст, даёт предпросмотр анкеты. Фото остаются локальными и сохраняются как WebP без исходных метаданных.
- Чат с постепенным выводом, отменой, повтором, копированием и черновиком. Профиль хранит предыдущие версии, изменения влияют на последующие mock-ответы.
- Иллюстрация из чата или из студии, очередь на одну активную задачу, отмена и симуляция нехватки VRAM. Демо подбирает иллюстрацию из комплекта. Галерея хранит параметры запроса, позволяет отфильтровать, экспортировать, удалить или повторить сцену.
- Добавление, редактирование, закрепление и удаление памяти. Закреплённая запись может появиться в следующем mock-ответе.
- Диагностика, профиль производительности и ручное переключение на целевой аппаратный профиль. Чат, галерея, память и настройки сохраняются в SQLite.

## Данные и тесты

Установленная версия Windows хранит данные в `Data` выбранной папки Velvet. [Перенос и обновления](docs/M201A_STORAGE_UPDATER.md). При запуске из исходников данные Windows по умолчанию находятся в `%LOCALAPPDATA%/Velvet/data`, на Linux и macOS по умолчанию в `~/.local/share/Velvet/data`. `VELVET_DATA_DIR` переопределяет каталог. Файлы SQLite включают пользовательские данные. База не шифруется приложением. Храните реальные данные только на своём компьютере и не используйте один каталог одновременно в нескольких экземплярах.

Сценарии Playwright очищают данные сервера на порту 8765. Запускайте их только с выделенным временным каталогом.

Для тестов архивов нужен 7‑Zip с поддержкой BCJ2. Тесты находят `7zz` или `7z` в `PATH`. Можно указать полный путь к исполняемому файлу через `VELVET_TEST_7ZIP`.

```sh
.venv/bin/pip install -r backend/requirements-dev.txt
.venv/bin/ruff check backend scripts
PYTHONPATH=backend .venv/bin/pytest -q backend/tests
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend run build
npm --prefix frontend exec -- playwright install chromium
VELVET_DATA_DIR="$(mktemp -d)" PYTHONPATH=backend .venv/bin/python -m velvet --port 8765
```

В другом терминале запустите `npm --prefix frontend run test:e2e`. Если совместимый Chromium уже установлен, можно задать путь через `VELVET_CHROMIUM`. Снимки фиксируют только вымышленные материалы. Портрет Алисы создан для Velvet посредством ImageGen, сцены нарисованы как оригинальные SVG.

## Сборка Tauri 2 на Windows

Для сборки понадобятся Windows x64, актуальный Rust MSVC, Visual Studio Build Tools с компонентом «Разработка классических приложений на C++», Windows SDK и WebView2 Runtime.

```powershell
.venv/Scripts/python.exe -m pip install -r backend/requirements-dev.txt
rustup target add x86_64-pc-windows-msvc
./scripts/Build-Windows.ps1
```

Сценарий собирает интерфейс и Python sidecar, проверяет локальный ответ упакованного backend и создаёт установщик NSIS в `desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. При сборке скачивается закреплённая версия 7‑Zip Extra и проверяется её SHA-256. Установщик также доступен из артефактов успешного workflow **Velvet Windows**. Контрольная сборка не подписана для автообновления.

В состав Windows-сборки входят `7za.exe` и `License.txt` из 7‑Zip Extra 26.06. [Исходный код и официальный пакет 7‑Zip](https://github.com/ip7z/7zip/releases/tag/26.06)

## Аппаратная приёмка

На целевом ПК (i5-13500, RTX 4070 Ti, ожидаемые 12 ГБ VRAM, 64 ГБ RAM) откройте **Настройки → Проверить устройство** и сверьте драйвер, свободную память и диск. После отдельного подключения моделей измеряйте время до первого токена, токены/с, время нейтрального изображения, пиковые VRAM/RAM, освобождение ресурсов между задачами и восстановление после OOM. Фиксируйте версии ПО, настройки, медиану и худший результат на одинаковых вымышленных сценариях. Текущие параметры очереди и OOM относятся только к MockProvider.
