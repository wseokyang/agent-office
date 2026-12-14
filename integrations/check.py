"""Check an Agent Office event route without sending a prompt or starting a model."""
import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", choices=("openwebui", "hermes"))
    engine = parser.parse_args().engine
    name = "AGENT_OFFICE_" + engine.upper() + "_EVENT_KEY"
    key = os.getenv(name, "")
    if not (16 <= len(key) <= 512 and all(33 <= ord(ch) <= 126 for ch in key)):
        sys.exit(name + " 환경 변수의 설정과 형식을 확인하세요.")
    base = os.getenv("AGENT_OFFICE_BRIDGE_URL", "http://127.0.0.1:8969").rstrip("/")
    try:
        url = urllib.parse.urlsplit(base)
        if (url.scheme not in ("http", "https") or not url.hostname or url.username is not None
                or url.password is not None or url.query or url.fragment):
            raise ValueError()
        request = urllib.request.Request(
            base + "/api/engines/" + engine + "/events",
            data=json.dumps({"type": "ping"}).encode(),
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        with opener.open(request, timeout=3) as response:
            if response.status != 202 or json.loads(response.read(512)) != {"accepted": True}:
                sys.exit("브리지 응답을 확인할 수 없습니다. 프록시와 브리지 주소를 확인하세요.")
    except urllib.error.HTTPError as error:
        if error.code == 401:
            sys.exit("인증이 거부됐습니다. 브리지와 플랫폼의 " + name + " 설정을 확인하세요.")
        sys.exit("HTTP " + str(error.code) + " 응답입니다. 프록시 경로와 브리지 버전을 확인하세요.")
    except ValueError:
        sys.exit("AGENT_OFFICE_BRIDGE_URL 형식 또는 브리지 응답을 확인하세요.")
    except (OSError, urllib.error.URLError):
        sys.exit("브리지에 연결하지 못했습니다. 주소, 네트워크와 인증서를 확인하세요.")
    print(engine + " 수신 경로와 인증을 확인했습니다. 이제 원래 화면에서 질문하세요.")


if __name__ == "__main__":
    main()
