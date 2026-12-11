"""Repórter de CPU/RAM para notebooks do Kaggle rodando em commit (Save & Run All).

O Kaggle não publica CPU/RAM de commit, então o próprio notebook envia a medição ao seu coletor
(Cloudflare Worker). Cole este arquivo numa célula do início do notebook e chame:

    start_reporter("título exato do notebook no Kaggle")

Pré-requisitos no notebook:
  - Internet ligada (Settings > Internet on).
  - Kaggle Secrets (Add-ons > Secrets) com KM_COLLECTOR_URL (endereço do Worker, https://...)
    e KM_INGEST_TOKEN (o mesmo INGEST_TOKEN configurado no Worker).

Só usa a biblioteca padrão e o psutil (já instalado no Kaggle). Falhas de rede nunca derrubam o
notebook: o repórter ignora o erro e tenta de novo no próximo intervalo.
"""

import json
import os
import threading
import time
import urllib.request
import uuid

import psutil

INTERVAL_SECONDS = 30


def _cgroup_number(path):
    try:
        with open(path) as handle:
            text = handle.read().strip()
        return int(text) if text.isdigit() else None
    except OSError:
        return None


def _memory():
    """(usado, limite) em bytes: usa o cgroup do contêiner quando existe."""
    used = _cgroup_number("/sys/fs/cgroup/memory.current")
    limit = _cgroup_number("/sys/fs/cgroup/memory.max")
    vm = psutil.virtual_memory()
    return (used if used is not None else vm.used), (limit if limit else vm.total)


def _secret(name):
    try:
        from kaggle_secrets import UserSecretsClient

        return UserSecretsClient().get_secret(name)
    except Exception:
        return os.environ.get(name)


def start_reporter(notebook, interval=INTERVAL_SECONDS, only_batch=True):
    """Inicia uma thread que envia CPU (% somada dos núcleos, teto 100 x núcleos) e RAM."""
    run_type = os.environ.get("KAGGLE_KERNEL_RUN_TYPE", "").lower()
    if only_batch and "interactive" in run_type:
        print("[repórter] sessão interativa: o coletor já mede; repórter desligado.")
        return None
    url = (_secret("KM_COLLECTOR_URL") or "").rstrip("/")
    token = _secret("KM_INGEST_TOKEN")
    if not url or not token:
        print("[repórter] faltam os segredos KM_COLLECTOR_URL e KM_INGEST_TOKEN.")
        return None

    run_id = uuid.uuid4().hex[:16]
    cores = psutil.cpu_count() or 4
    psutil.cpu_percent(interval=None)  # a primeira chamada só zera o contador

    def send():
        used, limit = _memory()
        body = json.dumps(
            {
                "notebook": notebook,
                "run": run_id,
                "cpu_pct": psutil.cpu_percent(interval=None) * cores,
                "ram_bytes": used,
                "ram_limit_bytes": limit,
                "cores": cores,
            }
        ).encode()
        request = urllib.request.Request(
            url + "/ingest",
            data=body,
            headers={"content-type": "application/json", "authorization": "Bearer " + token},
        )
        urllib.request.urlopen(request, timeout=10).read()

    def loop():
        while True:
            time.sleep(interval)
            try:
                send()
            except Exception as error:  # nunca derruba o notebook
                print("[repórter] falha ao enviar:", error)

    thread = threading.Thread(target=loop, name="kaggle-monitor-reporter", daemon=True)
    thread.start()
    print(f"[repórter] enviando CPU/RAM de '{notebook}' a cada {interval} s.")
    return thread
