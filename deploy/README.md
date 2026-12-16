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

---

## 레거시 OS(Node 18+을 못 올리는 환경)에 배포하기 — nana 사례

위 가이드는 Node 18+를 그대로 설치할 수 있는 최신 리눅스를 전제로 합니다.
사내망 안에서만 접속 가능해야 하는 등의 이유로 아주 오래된 OS(RHEL 6
계열, glibc 2.12 수준)에만 서버를 둘 수 있는 경우, Node 공식 바이너리와
이 레포의 서버 코드(ESM + optional chaining 등 최신 문법 사용) 둘 다를
그대로는 못 씁니다. 이 섹션은 실제로 그런 호스트(사내망 `192.168.23.15`,
"nana", RHEL 6.4/glibc 2.12/gcc 4.4.7)에 배포하며 검증한 절차입니다.

### 왜 일반 가이드대로 안 되는지

- **공식 Node 18+ 바이너리**: glibc 2.17 이상을 요구합니다(2.12에서는
  실행 자체가 `GLIBC_2.17' not found` 등으로 실패).
- **Node 14+를 소스에서 직접 빌드**: 이 OS의 gcc(4.4.7)로는 안 됩니다.
  Node의 C++14 소스가 `-std=gnu++1y`를 요구하는데, gcc 4.4.7은 이
  플래그 자체를 모릅니다(`cc1plus: error: unrecognized command line
  option`). gcc를 6.3+로 올리지 않는 한 최신 Node를 이 호스트에서 빌드할
  방법이 없습니다.
- 반대로 **이 호스트에서 실제로 실행되는 가장 최신 Node**는 공식
  **10.24.1**입니다(직접 바이너리를 올려 실행해 확인). 하지만
  `server/*.js`는 ESM import/export, optional chaining(`?.`), nullish
  coalescing(`??`)을 광범위하게 쓰는데 이는 Node 10의 V8이 파싱조차 못
  하는 문법입니다.

즉 "실행 가능한 Node 버전"과 "코드가 요구하는 Node 버전" 사이에
교집합이 없습니다. 이를 메우기 위해 **Babel로 서버 코드를 Node 10
호환 CommonJS로 빌드 시점에 자동 변환**하는 파이프라인(`dev/web`
브랜치 전용, `dev/mac`/일반 Electron 빌드에는 영향 없음)을 추가했습니다.

### 빌드 머신에서 준비할 것 (인터넷 되는 환경)

```bash
git clone <repo-url>
cd <repo>
git checkout dev/web
npm install
npm run build                  # dist/  (프론트엔드 정적 파일)
npm run build:server-legacy    # dist-server/ (Node 10 호환으로 트랜스파일된 서버)
```

서버 런타임 전용 `node_modules`를 별도로 준비합니다(프론트엔드/빌드
도구 의존성을 빼고, 네이티브 모듈 없이 순수 JS만 설치되도록):

```bash
mkdir /tmp/nana-node-modules && cd /tmp/nana-node-modules
cp <repo>/server/package.server.json package.json
npm install --omit=dev --no-optional --package-lock=false
# csv-parse가 package.json "exports" 맵을 쓰는데 Node 10은 이를 모르므로
# require('csv-parse/sync')가 실패합니다 — 아래 shim 파일을 추가:
cat > node_modules/csv-parse/sync.js <<'EOF'
module.exports = require('./dist/cjs/sync.cjs');
EOF
```

이 `dist/`, `dist-server/`(→ 배포 시 `server/`로 이름 변경), 방금 만든
`node_modules/`를 대상 호스트로 옮깁니다(사내망 안에서만 전송
가능하므로 git clone이 아니라 scp/sftp 등으로 직접 전달).

### 대상 호스트(nana)에서 준비할 것

Node 10.24.1 공식 바이너리를 받아 `/opt/node-v10/bin/node`에 둡니다
(이 바이너리 자체는 인터넷에서 받아 전달해야 하며, nana 위에서
빌드하거나 받을 필요는 없습니다).

```bash
mkdir -p /opt/node-v10/bin
cp node-v10.24.1-linux-x64/bin/node /opt/node-v10/bin/node
/opt/node-v10/bin/node --version   # v10.24.1 이 나오면 정상
```

node-gyp 등 Python을 요구하는 빌드 작업이 필요할 경우를 대비해
Python 2.7도 이 호스트에서 직접 소스 빌드해 두었습니다(gcc 4.4.7로
빌드 가능, 기본 탑재된 2.6.6은 Node 관련 빌드 스크립트가 요구하는
2.7 문법을 지원하지 않음):

```bash
# bzip2 개발 헤더가 없으면 Python의 bz2 모듈이 빠지므로 먼저 설치
# (소스에서 직접 빌드 — bzip2-1.0.8 기준)
cp bzlib.h /usr/local/include/
cp libbz2.so.1.0.8 libbz2.a /usr/local/lib/
ln -sf libbz2.so.1.0.8 /usr/local/lib/libbz2.so
ln -sf libbz2.so.1.0.8 /usr/local/lib/libbz2.so.1.0
echo '/usr/local/lib' > /etc/ld.so.conf.d/local.conf && ldconfig

cd Python-2.7.18
LDFLAGS='-L/usr/local/lib' CPPFLAGS='-I/usr/local/include' \
  ./configure --prefix=/opt/python27
make -j$(nproc)
make install
/opt/python27/bin/python2.7 -c 'import bz2; print("bz2 OK")'
```

애플리케이션 배치:

```bash
mkdir -p /srv/e-sim
cd /srv/e-sim
# 빌드 머신에서 옮긴 dist/, node_modules/ 를 그대로 배치하고
# dist-server/ 는 server/ 라는 이름으로 배치
#   /srv/e-sim/dist/
#   /srv/e-sim/server/      (= 빌드 머신의 dist-server/)
#   /srv/e-sim/node_modules/
```

기존에 다른 PC(Electron 앱)에서 이미 CR/diff 데이터를 수집해 둔 게
있다면, 처음부터 재수집할 필요 없이 그 데이터를 그대로 옮겨 쓸 수
있습니다 — Electron 앱의 데이터 디렉토리(macOS 기준
`~/Library/Application Support/mantis-cr-search-hub/data`)를 압축해
옮긴 뒤 `/srv/e-sim/data/`에 풀어두면, 서버가 기동 시 기존 DB를 그대로
읽어 들입니다(`[DB] Preserved existing database` 로그로 확인 가능).

### 서비스 등록 (SysV init — systemd 없는 호스트)

RHEL 6 계열은 systemd가 아니라 SysV init(`/etc/init.d` + `chkconfig`)을
씁니다. `deploy/mantis-cr-hub-initd.sh`를 사용하세요(systemd가 있는
호스트는 기존 `deploy/mantis-cr-hub.service`를 그대로 사용).

```bash
cp deploy/mantis-cr-hub-initd.sh /etc/init.d/mantis-cr-hub
chmod +x /etc/init.d/mantis-cr-hub
chkconfig --add mantis-cr-hub
chkconfig mantis-cr-hub on      # 부팅 시 자동 시작
service mantis-cr-hub start
service mantis-cr-hub status    # "node (pid ####) is running..." 확인
```

스크립트 상단의 `NODE_BIN`/`APP_DIR`/`APP_ENTRY` 경로를 실제 설치
위치에 맞게 수정해서 사용하세요(기본값은 nana 기준 `/opt/node-v10`,
`/srv/e-sim`).

### nana에 실제로 적용된 값 (참고용 실 사례)

| 항목 | 값 |
|---|---|
| 애플리케이션 루트 | `/srv/e-sim` (`server/`, `dist/`, `node_modules/`, `data/`) |
| Node 바이너리 | `/opt/node-v10/bin/node` (v10.24.1) |
| Python | `/opt/python27` (2.7.18, 직접 빌드) |
| 서비스 스크립트 | `/etc/init.d/mantis-cr-hub` |
| 로그 | `/var/log/mantis-cr-hub.log` |
| PID 파일 | `/var/run/mantis-cr-hub.pid` |
| `PORT` | `3001` |
| `USER_DATA_DIR` | `/srv/e-sim` (→ 실제 데이터는 `/srv/e-sim/data/`) |
| `NODE_ENV` | `production` |
| 실행 플래그 | `--experimental-worker` (Node 10의 `worker_threads`가 실험적 기능이라 필요 — 이 레포는 CR diff JSON 파싱/직렬화에 워커 스레드 사용) |
| 접속 주소 | `http://192.168.23.15:3001` (사내망 내부 전용, 외부 인터넷 접속 불가) |

### 이 레거시 빌드에서 발견/수정한 문제들

- **`title.matchAll is not a function`**: `String.prototype.matchAll`은
  ES2020(Node 12+)부터 지원 — Babel의 `@babel/preset-env`는 문법만
  다운레벨하고 런타임 메서드는 안 바꿔주므로, `useBuiltIns: 'usage'` +
  `core-js`로 필요한 폴리필(matchAll, Promise.allSettled/any,
  Array.flatMap 등)을 빌드 시점에 자동 주입하도록 설정했습니다
  (`babel.server.config.cjs`).
- **`csv-parse/sync` 모듈을 못 찾음**: Node 10은 `package.json`의
  `exports` 필드(서브패스 매핑)를 모릅니다 — 위 "빌드 머신에서 준비할
  것"의 shim 파일로 해결.
- **`__filename`/`__dirname` 변수가 자기 자신을 참조하는 버그**:
  `import.meta.url`로 `__filename`/`__dirname`을 직접 만드는 코드가
  있었는데, 이를 CommonJS로 변환하는 Babel 플러그인이 CommonJS가 이미
  제공하는 동명의 전역과 충돌했습니다 — 소스에서 변수명을
  `_moduleFilename`/`_moduleDirname`으로 변경해 해결(이 변경은
  `dev/mac` 등 다른 브랜치에도 무해하게 적용 가능).
- **`ssh2`의 `cpu-features` 네이티브 모듈**: optionalDependency라 설치
  단계에서 제외해도 ssh2 자체는 순수 JS 폴백으로 정상 동작합니다
  (CPU별 암호화 최적화만 못 쓸 뿐) — `--no-optional`로 설치 시 자동
  제외됩니다.
