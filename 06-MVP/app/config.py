from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path


def _load_env_file(path: Path) -> None:
    """加载 KEY=VALUE 文件；不覆盖已有环境变量（部署平台 Secrets 优先）。"""
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def _bootstrap_env() -> None:
    candidates: list[Path] = []
    explicit = os.getenv("APP_SECRETS_FILE")
    if explicit:
        candidates.append(Path(explicit))
    # 本地开发：密钥放在仓库外的用户目录，绝不进入仓库
    if os.name == "nt":
        candidates.append(Path.home() / ".gap-miner" / "secrets.env")
    candidates.append(Path(__file__).resolve().parent.parent / ".env")
    for candidate in candidates:
        if candidate.exists():
            _load_env_file(candidate)
            break


_bootstrap_env()


@dataclass(frozen=True)
class Settings:
    app_env: str = field(default_factory=lambda: os.getenv("APP_ENV", "local"))
    port: int = field(default_factory=lambda: int(os.getenv("PORT", "7860")))
    demo_username: str = field(default_factory=lambda: os.getenv("DEMO_USERNAME", "demo"))
    demo_password: str = field(default_factory=lambda: os.getenv("DEMO_PASSWORD", ""))
    session_secret: str = field(default_factory=lambda: os.getenv("SESSION_SECRET", ""))
    deepseek_api_key: str = field(default_factory=lambda: os.getenv("DEEPSEEK_API_KEY", ""))
    deepseek_base_url: str = field(default_factory=lambda: os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com/anthropic"))
    deepseek_model: str = field(default_factory=lambda: os.getenv("DEEPSEEK_MODEL", "deepseek-v4-pro"))
    deepseek_light_model: str = field(default_factory=lambda: os.getenv("DEEPSEEK_LIGHT_MODEL", "deepseek-flash"))
    baidu_ocr_api_key: str = field(default_factory=lambda: os.getenv("BAIDU_OCR_API_KEY", ""))
    baidu_ocr_secret: str = field(default_factory=lambda: os.getenv("BAIDU_OCR_SECRET", ""))
    baidu_ocr_endpoint: str = field(default_factory=lambda: os.getenv("BAIDU_OCR_ENDPOINT", "accurate_basic"))
    hf_token: str = field(default_factory=lambda: os.getenv("HF_TOKEN", ""))
    hf_endpoint: str = field(default_factory=lambda: os.getenv("HF_ENDPOINT", "https://hf-mirror.com"))
    hf_dataset: str = field(default_factory=lambda: os.getenv("HF_DATASET", ""))
    hf_space: str = field(default_factory=lambda: os.getenv("HF_SPACE", ""))
    github_repo: str = field(default_factory=lambda: os.getenv("GITHUB_REPO", ""))
    data_dir: str = field(default_factory=lambda: os.getenv("DATA_DIR", str(Path(__file__).resolve().parent.parent / "data")))

    @property
    def effective_session_secret(self) -> str:
        return self.session_secret or secrets.token_urlsafe(32)

    @property
    def ocr_configured(self) -> bool:
        return bool(self.baidu_ocr_api_key and self.baidu_ocr_secret)

    @property
    def hf_configured(self) -> bool:
        return bool(self.hf_token and self.hf_dataset)


settings = Settings()
