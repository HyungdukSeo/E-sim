# 웹서버로 배포하기 (Linux)

`server/index.js`는 Electron과 완전히 독립적인 순수 Node/Express 서버입니다.
빌드된 프론트(`dist/`)도 이 서버가 직접 정적 파일로 서빙하므로, Electron 없이
`node server/index.js` 하나만 띄우면 사내 여러 사람이 브라우저로 접속해
쓸 수 있는 공용 웹 서비스가 됩니다.

## 요구 사항

- Node.js 18+ (레포 루트의 `.nvmrc`/`package.json` engines 참고 — 없다면 LTS 권장)
- ClearCase 서버에 SSH로 접속 가능한 네트워크 환경 (지금 쓰는 서버와 동일)

## 최초 설치

```bash
git clone <repo-url> /opt/mantis-cr-hub
cd /opt/mantis-cr-hub
git checkout dev/web   # 웹서버용 브랜치
npm install
npm run build          # dist/ 생성 (서버가 이걸 정적으로 서빙)
```

## 실행 (개발/임시 확인용)

```bash
npm run start:web   # build + node server/index.js
```

기본 포트는 3001이며, 이미 사용 중이면 자동으로 다음 포트로 올라갑니다
(`PORT` 환경변수로 고정 가능).

## 상시 구동 (systemd)

1. `deploy/mantis-cr-hub.service`를 `/etc/systemd/system/`에 복사하고
   `WorkingDirectory`를 실제 체크아웃 경로로 수정합니다.
2. 등록 및 기동:

```bash
sudo cp deploy/mantis-cr-hub.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mantis-cr-hub
sudo systemctl status mantis-cr-hub
```

3. 코드 업데이트 시:

```bash
cd /opt/mantis-cr-hub
git pull
npm install        # 의존성 변경이 있을 때만
npm run build
sudo systemctl restart mantis-cr-hub
```

## 데이터 위치

- `USER_DATA_DIR` 환경변수를 지정하지 않으면 데이터(ClearCase CR 캐시,
  diff 캐시, 설정 등)는 레포 안의 `data/` 디렉토리에 저장됩니다.
- 레포를 다시 clone하거나 `git pull`로 깨끗이 되돌릴 때 데이터까지 함께
  사라지는 걸 피하려면, `USER_DATA_DIR`을 레포 바깥 경로(예:
  `/var/lib/mantis-cr-hub`)로 지정하세요. 실제 데이터는 그 아래
  `<USER_DATA_DIR>/data/`에 저장됩니다.

## 접속

서버가 뜬 뒤, 사내망의 다른 PC에서 브라우저로
`http://<서버 IP>:3001` 로 접속하면 됩니다 (Electron 앱 설치 불필요).
현재 접속 중인 창/탭 수는 화면 상단에 표시됩니다.

## 참고: 동시 사용 시 주의사항

- 이 서버는 여러 명이 동시에 접속해 쓰는 것을 전제로 일부 내부 로직
  (SSH 커넥션 풀, 백그라운드 CR diff 인덱서의 트래픽 기반 속도 조절 등)이
  조정되어 있습니다(dev/web 브랜치 기준).
- ClearCase SSH 접속 정보(`설정` 화면에서 입력)는 전체 사용자가 공유하는
  서버 설정 파일(`data/settings.json`)에 저장됩니다 — 개인별 자격증명이
  아니라 서비스 공용 계정 사용을 전제로 합니다.
