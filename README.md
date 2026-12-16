# ⚡ Mantis CR Ultra Search & AI Hub

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.8-blue.svg?style=for-the-badge" alt="Version 1.0.8" />
  <img src="https://img.shields.io/badge/ClearCase-Web%20Diff-brightgreen.svg?style=for-the-badge" alt="ClearCase Web Diff" />
  <img src="https://img.shields.io/badge/Dataset-Background%20Auto%20Indexer-emerald.svg?style=for-the-badge" alt="Background Diff Indexer" />
  <img src="https://img.shields.io/badge/Cross%20CR-Code%20Comparison-purple.svg?style=for-the-badge" alt="Cross CR Comparison" />
  <img src="https://img.shields.io/badge/AI-OmniRoute%20%7C%20Claude%20%7C%20Codex%20%7C%20Antigravity-6366f1.svg?style=for-the-badge" alt="Multi AI Provider" />
  <img src="https://img.shields.io/badge/Encoding-EUC--KR%20%7C%20CP949%20%7C%20UTF--8-orange.svg?style=for-the-badge" alt="Multi-Encoding" />
  <img src="https://img.shields.io/badge/Portable%20DB-7%2C700%2B%20CRs-magenta.svg?style=for-the-badge" alt="Portable DB" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg?style=for-the-badge" alt="Cross Platform" />
</p>

<p align="center">
  <strong>사내 Mantis CR 시스템(7,700+건)의 초고속 검색, 통계 대시보드, ClearCase 실시간 Web vimdiff, 백그라운드 소스코드 Diff 데이터셋 무인 자동 구축, 복수 CR 코드 변경점 교차 비교 분석을 지원하는 올인원 엔지니어링 플랫폼</strong>
</p>

---

## 📸 주요 화면 갤러리 (Key Screenshots)

### 1. 📊 통합 통계 분석 대시보드 (Analytics Dashboard)
> 프로젝트별, 월별 발생 추이, 처리 상태 현황(도넛 차트), 최다 수정 파일 순위를 한눈에 실시간 모니터링합니다.

![통계 대시보드](docs/images/01_dashboard.png)

---

### 2. ⚡ 초고속 실시간 복합 검색 허브 & 고객사/사이트 스마트 아코디언 (Ultra Search Hub)
> 7,700건 이상의 대용량 CR을 **0.05초** 만에 검색합니다. **625개 고객사/사이트**를 전용 실시간 검색창, 자모/알파벳 초성별 아코디언 접기/펼치기, 퀵 점프 칩(`A~Z`, `ㄱ~ㅎ`), 상위 핵심 고객사를 한눈에 보는 `인기순 Top 20` 탭으로 쾌적하게 필터링합니다.

![CR 검색 허브](docs/images/02_search_hub.png)

---

### 3. 🔍 복수 CR 코드 변경점 교차 비교 분석 (Cross CR Comparison)
> 검색 결과 테이블에서 2~3개의 CR을 체크박스로 선택 후 **`[⚡ 코드 변경점 교차 비교 분석]`**을 클릭하면, 각 CR의 수정 소스 파일 Diff를 대조하여 공통 수정 파일 및 코드 변경 흐름을 AI 엔진이 비교표와 함께 심층 분석합니다.

![복수 CR 교차 비교 모달](docs/images/09_cr_cross_comparison.png)

---

### 4. ⚙️ 로컬 소스코드 Diff 데이터셋 무인 자동 구축 현황 (Background Diff Indexer)
> 앱이 실행되어 있는 동안 ClearCase 서버에 부하를 주지 않도록 **1.5초 안전 쿨다운(Throttle)**을 두고 백그라운드에서 전수 Unified Diff를 자동 수집합니다. Mantis 동기화 시 새로 추가되거나 갱신된 CR은 우선순위 큐(Priority Queue)에 자동 등록되어 즉시 증분 반영됩니다. 환경설정 창에서 **실시간 완성률(%) 프로그레스 바**와 상세 통계를 확인하고 일시정지/재개할 수 있습니다.

![Diff 데이터셋 구축 현황](docs/images/10_diff_dataset_settings.png)

---

### 5. 📁 CR 상세 정보 & 🤖 AI 코드 Diff 종합 분석 (CR Detail & AI Analysis)
> CR의 문제 요약, 상세 원인, 해결 방안, 계층형 압축 폴더 트리(Folder Tree)뿐만 아니라, **`[🤖 AI 코드 Diff 종합 분석]`** 탭에서 해당 CR의 핵심 소스 변경점을 AI가 전문 엔지니어 관점에서 요약·해설합니다.

![CR 상세 모달 및 AI 코드 Diff 분석](docs/images/03_cr_detail_ai_diff.png)

---

### 6. 🔀 ClearCase 실시간 Web vimdiff & 한글 인코딩 변환기 (Web Diff Viewer)
> 원격 ClearCase 서버의 이전 버전(`@@/main/N-1`)과 수정 버전(`@@/main/N`)을 실시간으로 가져와 **수백~수천 줄의 원본 소스를 Side-by-Side로 정렬 및 단어 단위 변경점(Token Diff)**을 비교합니다.  
> 좌/우 화면별로 **EUC-KR, CP949, UTF-8** 인코딩을 실시간 선택하여 한글 주석 깨짐 없이 즉시 확인할 수 있습니다.

![ClearCase Web Diff](docs/images/04_web_diff.png)

---

### 7. 🤖 AI 에이전트 버그 원인 분석 및 유사 CR 탐색 (AI Agent Hub)
> 자연어 검색을 통해 유사한 과거 장애/수정 이력을 빠르게 찾고, 문제 원인 및 패치 가이드를 제공합니다.

![AI 에이전트](docs/images/05_ai_agent.png)

---

### 8. 🌗 라이트 / 다크 테마 스위처 (Theme Switcher)
> 헤더 우측의 토글로 라이트/다크/개발자 테마를 즉시 전환합니다. 다크 모드는 눈의 피로를 줄이는 딥 에메랄드·포레스트 그린 톤으로 가독성을 개선했습니다.

| 라이트 테마 | 다크 테마 |
| :---: | :---: |
| ![라이트 테마](docs/images/07_theme_light.png) | ![다크 테마](docs/images/07_theme_dark.png) |

---

### 9. 🧠 멀티 AI 공급자 & OmniRoute 로컬 게이트웨이 연동 (Multi AI Provider Settings)
> 로컬 NLP, **OmniRoute(로컬 AI Gateway)**, Custom LLM, Codex, Antigravity, **Claude(Anthropic)**를 지원합니다. 특히 오픈소스 로컬 AI 게이트웨이 [OmniRoute](https://github.com/diegosouzapw/OmniRoute)와의 원클릭 연동으로 Claude, OpenAI, Gemini, Ollama 등의 공급자를 로컬 포트(20128)에서 스마트 분기(`auto`, `auto/coding`, `auto/fast`, `auto/cheap`) 처리할 수 있습니다.

![AI 공급자 설정](docs/images/08_settings_ai_provider.png)

---

### 10. 🕒 VOB 변경 이력 탭 (VOB History View)
> 헤더의 **`VOB 변경 이력`** 탭은 CR 번호와 무관하게 **VOB(ClearCase 최상위 소스 저장소) 단위**로 코드 변경 흐름을 시간순으로 탐색하는 전용 화면입니다.
> * **왼쪽 VOB 목록(339개)**: 실시간 검색창(예: `POTS_KT`)으로 VOB를 찾고, 각 항목에 관련 CR 수와 변경 파일 수가 함께 표시됩니다.
> * **오른쪽 수집 현황 요약**: 선택한 VOB의 `관련 CR N건` · `수집됨` · `아직 수집 안됨` · `일부만 수집됨` 건수를 뱃지로 집계하고, **`[미수집·부분수집분 우선 수집 요청]`** 버튼 하나로 Mantis 실시간 체크인과 누락 파일을 점검해 백그라운드 수집 큐의 **최우선순위**로 밀어 넣습니다.
> * **파일 변경 목록**: 서브 경로 + 파일명(확장자별 아이콘), 해당 CR 제목, 수집 상태(`수집됨` / `미수집` / 부분 비교 경고), 보고일, CR 번호를 한 줄로 보여주며 파일명·CR 번호·제목으로 즉시 필터링됩니다. `.so`/`.exe` 등 바이너리 확장자를 가진 쉘·파이썬 스크립트는 **`[강제로 수집리스트에 포함]`** 으로 텍스트 수집 대상에 등록할 수 있습니다.

![VOB 변경 이력 탭 - 파일 목록 및 수집 현황](docs/images/16_vob_history_file_list.png)

#### 10-1. 📚 파일 전체 버전 이력 인라인 펼침 & 전체 나열 (Full Version Chain Strip)
> 파일 항목을 펼치면 별도 버튼 없이 **해당 파일의 전체 버전 이력(`@@/main/0` ~ 최신)** 이 즉시 로드됩니다. **`[전체 나열]`** 모드는 모든 버전을 가로 컬럼으로 늘어놓고 **각 컬럼을 바로 왼쪽 버전과 비교**하며, 모든 버전의 행 높이를 **수평 정렬(동기화)** 하여 마우스 휠 하나로 전 컬럼이 동시에 스크롤됩니다. 컬럼 상단에는 해당 버전을 만든 **CR 번호** 가 표시되어 어떤 CR이 무엇을 바꿨는지 한눈에 추적할 수 있고, 컬럼마다 **독립 인코딩 드롭다운**(EUC-KR/CP949/UTF-8/ISO-8859-1)과 **버전 파일 다운로드** 버튼이 붙어 있습니다.

![파일 전체 버전 이력 전체 나열](docs/images/17_vob_version_chain_strip.png)

#### 10-2. 🔀 2-Way 분할 비교 & 단계별 비교 (Beyond Compare Style 2-Way Diff)
> **`[2-Way 비교]`** 모드는 Beyond Compare 스타일의 전문 좌/우 분할 뷰입니다. 상단 **`단계별 비교`** 칩(`v0 → v1`, `v1 → v2` …)을 누르거나 **좌/우 드롭다운**으로 임의의 두 버전을 골라 비교하고, 총 변경 블록 수와 **이전/다음 변경 블록 이동**(`Shift+↑/↓`), **`[좌우 반전]`**, 좌·우 버전별 파일 다운로드를 지원합니다. 툴바에서 **전체 버전 인코딩 일괄 변경**, **줄바꿈 토글**, **`[ZIP 다운로드]`**(모든 버전을 ZIP 하나로)를 바로 실행할 수 있습니다.

![2-Way 분할 비교](docs/images/18_vob_two_way_diff.png)

#### 10-3. 🖥️ 크게 보기 전체 화면 비교 (Fullscreen Multi-Version Compare)
> **`[크게 보기]`** 를 누르면 동일한 2-Way / 전체 나열 비교가 **화면 전체를 채우는 전용 모달**로 열립니다. 상단에 파일 경로와 `전체 버전 0 ~ N (M개)` 요약, **`[전체 버전 다운로드 (ZIP)]`**, 인코딩 일괄 변경, 코드 줄바꿈, **이전/다음 버전 컬럼으로 가로 스크롤** 버튼이 모이고, `ESC`로 닫힙니다.

![크게 보기 전체 화면 멀티 버전 비교](docs/images/19_vob_fullscreen_multi_version.png)

#### 10-4. 🗂️ VOB 관련 CR 카드 목록 팝업 (VOB Related CRs)
> 요약 뱃지의 **`[목록 보기]`** 를 누르면 이 VOB 소스코드를 수정한 **전체 CR 카드 목록과 수집 상태**가 팝업으로 열립니다. `전체 / 수집완료 / 미수집·부분` 탭과 `최신 등록순 / VOB 파일 많은순 / CR 번호순` 정렬, CR 번호·제목·보고자·모듈 검색을 지원하며 카드마다 고객사, 모듈 태그, 이 VOB에서 변경된 파일 수(`N개 / 전 M개`), 수집 상태 뱃지와 **`[상세 보기]`** 링크가 표시됩니다.

![VOB 관련 CR 카드 목록 팝업](docs/images/20_vob_related_crs_modal.png)

---

### 11. 🌳 VOB 계보도 트리 (VOB Lineage Tree)
> Mantis의 `VOB 생성` 레코드에서 **기준 VOB → 생성 VOB** 관계를 추출하여 406개 VOB 전체를 **Base → Derived 계층 트리**로 시각화합니다. 상단 검색창으로 VOB 이름·베이스 VOB·고객사명을 실시간 검색하고, 인프라/LGU+/SKB/KT/KCT 등 계열별 탭으로 좁혀볼 수 있습니다. 각 노드에는 생성일, 생성 레코드 번호, 해당 VOB에 체크인된 CR 수와 파일 수가 표시되며 `[변경 이력]` 버튼으로 VOB 변경 이력 화면으로 바로 이동합니다. 레코드 상세 뷰의 `[계보 트리에서 보기]`를 누르면 해당 VOB에 포커스된 상태로 열립니다.

![VOB 계보도 트리](docs/images/15_vob_lineage_tree_focus.png)

---

### 12. 🏷️ 원본 DB 태그 ID 접두어 & 비-CR 레코드 구분 (Record ID Prefix)
> Mantis 번호 공간을 공유하지만 CR이 아닌 항목(`VOB 생성` / `Package 제작` / `장애내역`)을 카드·테이블·유사 CR·교차 비교·AI 에이전트 전반에서 구분합니다. 실제 CR은 ClearCase 체크인 로그의 태그를 그대로 따라 **`crdb #0016126`** 또는 **`nqadb #0012345`** 로, 그 외 레코드는 **`vob #0016096`**, **`Package 제작 #0013713`**, **`장애내역 #0012240`** 처럼 원래 이름으로 표시됩니다. 체크인 로그가 없는 CR은 프로젝트별 기본 태그(XIP G3·X-XIC → `nqadb`, 그 외 `crdb`)를 사용합니다.

![원본 DB 태그 ID 접두어](docs/images/12_record_id_prefix_cards.png)

---

### 13. 📦 VOB 생성 / Package 제작 전용 레코드 뷰 (Non-CR Record View)
> 체크인 로그와 소스 Diff가 존재하지 않는 비-CR 레코드는 기존 CR 상세 창 대신 **전용 레코드 뷰**로 열립니다. `VOB 생성` 레코드는 Mantis `[VOB]` 사용자 정의 필드(기준 VOB, 생성 위치, Trigger 설정 유무, History)를 파싱하여 **기준 VOB → 생성 VOB** 카드와 17단계 **VOB 계보 History 타임라인**을 보여주고, `Package 제작` 레코드는 `[PKG]` 필드(용도/제품/Type/대상 VOB/적용예정 SITE/제작기한/OS Type/변경 lib·blk/시험의뢰·완료번호/관련 CR번호/제작요청사항/제작내역/File)를 메타 그리드와 텍스트 블록으로 정리합니다. 상세 창을 열 때 Mantis 조회는 레코드당 1회만 수행되어 `Mantis 갱신`이 무한 반복되던 문제도 함께 해결되었습니다.

| VOB 생성 레코드 | Package 제작 레코드 |
| :---: | :---: |
| ![VOB 생성 레코드 뷰](docs/images/13_vob_creation_record_view.png) | ![Package 제작 레코드 뷰](docs/images/14_package_record_view.png) |

---

### 14. 👁️ View 변경 이력 탭 (ClearCase View-Scoped History)
> 헤더의 **`View 변경 이력`** 탭은 ClearCase **setview 이름(예: `hyungduk_view`) 기준**으로 "이 View에서 누가 어떤 VOB의 어떤 CR·파일을 작업했는지"를 추적합니다. 수집된 체크인 로그에 찍힌 View 태그를 집계해 **View 목록(147개)** 을 CR 수·VOB 수와 함께 보여주고, View를 고르면 **VOB → CR → 파일 목록 → Diff 모달** 순으로 드릴다운됩니다. 검색창은 단계가 바뀌어도 상단에 고정되어 View/VOB/CR/파일명을 바로 좁혀볼 수 있고, `[목록]` 버튼으로 언제든 View 목록으로 돌아갑니다.

![View 변경 이력 - View 목록](docs/images/22_view_history_view_list.png)

> VOB 패널에는 해당 View가 작업한 VOB와 CR 수, CR 패널에는 CR 번호·제목·작성자·보고일·파일 수, 파일 패널에는 View 범위의 변경 파일과 변경 상태가 나열되며 `[CR 상세]` 로 CR 상세 창까지 바로 이동합니다.

![View 변경 이력 - View → VOB → CR → 파일 드릴다운](docs/images/23_view_history_drilldown.png)

> 파일을 누르면 VOB 변경 이력과 동일한 **2-Way / 전체 나열 비교 모달**이 열립니다. 각 버전 컬럼 헤더에는 CR 번호와 함께 **체크인을 수행한 ClearCase View 태그와 날짜**(예: `hyungduk_view · 2025-11-03`)가 표시되고, CR이 연결되지 않은 체크인도 `cleartool lshistory` 폴백으로 작성자·View·날짜를 복원합니다. 인코딩은 파일/버전마다 **EUC-KR / UTF-8을 자동 판별**하며, 판별 결과 옆 드롭다운으로 수동 변경할 수 있습니다.

![View 변경 이력 - 버전별 작성 View/날짜가 표시된 2-Way 비교](docs/images/24_view_history_diff_modal.png)

---

### 15. ⚖️ VOB 비교 (VOB Compare)
> 헤더의 **`VOB 비교`** 탭은 **같은 BASE에서 분기된 두 VOB의 최종 파일 상태**를 비교해 **머지가 누락된 파일**을 찾습니다. ClearCase 디렉토리 전체를 스캔하는 대신 각 VOB에 CR로 귀속된 파일 합집합만 대상으로 삼아 **실제로 다른 파일만** 추려내며, 서버 백그라운드 작업으로 실행되어 진행률을 실시간 폴링하고 `[중지]` 버튼으로 언제든 멈출 수 있습니다.
> * **VOB A / VOB B** 검색 선택, 좌우 교체(⇄), 각 측 `[최신으로 갱신]`
> * 결과 헤더에 `비교 대상 N개 중 상이 M개` 집계, 파일명 검색
> * **`A에서만 수정된 내역 숨기기` / `B에서만 수정된 내역 숨기기`** 체크박스 — 둘 다 켜면 **양쪽 모두 수정된 파일(충돌 후보)** 만 남음
> * **트리 / 목록** 전환 — 트리는 기본 접힘 디렉토리 구조로, 한쪽에만 있는 큰 서브트리(대소문자 차이 등)를 수십 줄 스크롤 없이 폴더 단위로 묶어 보여줌. 파일마다 `A CR#…` / `B CR#…` 뱃지로 각 측 최종 수정 CR 표시
> * 파일 클릭 시 A/B Diff 뷰 — **공백·들여쓰기만 다른 차이 무시** 옵션(이 화면 한정, 다른 Diff 화면은 바이트 단위 정확 비교 유지), A/B 측 인코딩 자동 판별 + 수동 변경

![VOB 비교 - 트리 뷰](docs/images/21_vob_compare_tree.png)

---

## ✨ 핵심 기능 요약 (Key Features)

| 기능 | 설명 |
| :--- | :--- |
| **🤖 로컬 Diff 데이터셋 무인 자동 구축** | 앱이 실행되어 있는 동안 1.5초 안전 간격으로 ClearCase 서버 부하 없이 백그라운드 전수 수집. Mantis 동기화 시 갱신/신규 CR 우선순위 큐(Priority Queue) 자동 증분 반영 |
| **📊 데이터셋 실시간 완성률(%) 모니터링** | 환경설정 창에서 실시간 프로그레스 바(0~100%), 인덱싱된 CR/파일 수/디스크 용량(MB) 실시간 집계 및 원클릭 일시정지/재개 토글 제공 |
| **🔀 복수 CR 코드 변경점 교차 비교** | 검색 테이블에서 2~3개 CR 선택 후 `[⚡ 코드 변경점 교차 비교 분석]` 원클릭 실행. 공통 수정 파일 및 변경 흐름 AI 종합 비교 보고서 제공 |
| **🕒 VOB 변경 이력 탭** | CR 번호와 무관하게 VOB 단위로 변경 흐름을 시간순 탐색. VOB별 관련 CR·수집됨·미수집·부분수집 건수 집계, `[미수집·부분수집분 우선 수집 요청]` 원클릭, 파일명/CR/제목 필터, 바이너리 확장자 스크립트 강제 텍스트 수집 등록 |
| **📚 파일 전체 버전 이력 전체 나열** | 파일을 펼치면 버튼 없이 `@@/main/0`~최신 전체 버전이 가로 컬럼으로 즉시 표시. 각 컬럼은 바로 왼쪽 버전과 비교되고 모든 컬럼의 행 높이가 수평 정렬·동시 스크롤되며, 컬럼 상단에 해당 버전을 만든 CR 번호 표시, 컬럼별 독립 인코딩 및 버전 다운로드 |
| **🔀 2-Way 분할 비교 (Beyond Compare 스타일)** | 단계별 비교 칩(`v0 → v1` …) 또는 좌/우 드롭다운으로 임의 두 버전 비교. 변경 블록 수 집계, 이전/다음 블록 이동(`Shift+↑/↓`), 좌우 반전, 좌·우 버전 다운로드, 전체 버전 ZIP 다운로드, 인코딩 일괄 변경, 줄바꿈 토글 |
| **🖥️ 크게 보기 전체 화면 비교** | 2-Way / 전체 나열 비교를 화면 전체 모달로 확장. 이전/다음 버전 컬럼 가로 스크롤 버튼, 전체 버전 ZIP, 인코딩·줄바꿈 제어, `ESC` 닫기 |
| **🗂️ VOB 관련 CR 카드 팝업** | 선택 VOB 소스를 수정한 전체 CR 카드 목록과 수집 상태를 팝업으로 확인. 전체/수집완료/미수집·부분 탭, 최신 등록순·VOB 파일 많은순·CR 번호순 정렬, 검색, 카드별 변경 파일 수와 상세 보기 링크 |
| **🌳 VOB 계보도 트리** | `VOB 생성` 레코드의 기준 VOB → 생성 VOB 관계로 406개 VOB를 Base → Derived 계층 트리로 시각화. 계열별 탭, 실시간 검색, 노드별 생성일·CR 수·파일 수 표시, 레코드 상세 뷰에서 해당 VOB 포커스 이동 |
| **🏷️ 원본 DB 태그 ID 접두어** | CR은 체크인 로그 태그 그대로 `crdb #…` / `nqadb #…`, 비-CR 레코드는 `vob #…` / `Package 제작 #…` / `장애내역 #…` 로 카드·테이블·비교·AI 전반에 표시 |
| **📦 비-CR 레코드 전용 뷰** | `VOB 생성`·`Package 제작`·`장애내역` 항목은 CR 창 대신 전용 뷰로 열림. Mantis `[VOB]`/`[PKG]` 사용자 정의 필드를 파싱해 기준 VOB → 생성 VOB, 계보 History 타임라인, 패키지 용도/대상 VOB/제작요청사항/File 등을 정리. 서버 기동 시 기존 DB의 레코드 제목(`[완료][고객사] VOB명 …`)을 1회 재파싱 |
| **🔄 Mantis 갱신 시 작성 내용 재수집** | 동기화에서 변경이 감지된 CR은 첨부파일·원인분석·보완내역 등 작성 내용을 다시 스크랩하고, `Mantis 갱신` 시 제목/상태/담당자/보고자/최종 갱신일도 함께 반영 |
| **👁️ View 변경 이력 탭** | ClearCase setview 이름 기준으로 View 목록(147개) → VOB → CR → 파일 → Diff 모달 드릴다운. 고정 검색창, CR 수/VOB 수/파일 수 집계, CR 상세 바로가기 |
| **✍️ 버전별 작성자(View)·날짜 표시** | 모든 Diff 뷰(인라인/크게 보기/모달)의 버전 헤더에 체크인을 수행한 ClearCase View 태그와 날짜 표시. CR 미연결 체크인은 `cleartool lshistory` 폴백으로 복원 |
| **🔤 인코딩 자동 판별** | 파일/버전마다 EUC-KR vs UTF-8을 자동 판별(`TextDecoder fatal`)해 디코딩, 판별 결과 옆 드롭다운으로 수동 변경 |
| **⚖️ VOB 비교** | 같은 BASE에서 분기된 두 VOB의 최종 파일 상태 비교로 머지 누락 탐지. 백그라운드 작업+진행률 폴링+중지, A/B 한쪽만 수정 숨기기(둘 다 켜면 충돌 후보만), 접힘 트리/목록 뷰, 파일별 A/B 최종 CR 뱃지, 공백 차이 무시 Diff |
| **🏢 고객사/사이트(625개) 스마트 필터** | 전용 실시간 검색창, 알파벳(A~Z) & 한글 초성(ㄱ~ㅎ)별 접기/펼치기 아코디언 그룹, 퀵 점프 칩 바, 상위 20대 `인기순 Top` 탭 및 선택 뱃지 모아보기 지원 |
| **🚀 ClearCase 실시간 Web vimdiff** | 터미널 SSH에 접속하여 일일이 `vimdiff` 명령을 입력할 필요 없이, 브라우저에서 **`[⚡ Diff]`** 버튼 하나로 이전 버전과 현재 버전의 소스 코드 변경점을 직관적인 Side-by-Side 테이블로 즉시 비교 |
| **🔤 무손실 한글 인코딩 실시간 스위처** | 레거시 교환기/통신 C/C++ 소스 및 스크립트의 **EUC-KR (한국어 기본)**, **CP949**, **UTF-8**, **ISO-8859-1** 인코딩을 좌/우 독립 드롭다운으로 0ms 즉각 전환 |
| **🛡️ 엔터프라이즈급 SSH 세션 안전 관리** | 요청 시점에만 안전하게 통신하고 완료 즉시 소켓을 완전 파괴(`conn.destroy()`)하여 서버 측 좀비 프로세스 및 SSH 동시 접속 한도 초과(`MaxStartups`)를 100% 방지 |
| **📦 7,700+건 독립 휴대용 포터블 DB** | 원격 Mantis 서버에 부하를 주지 않고, 로컬 메모리/파일 기반 초고속 검색 및 증분 동기화(Incremental Upsert) 지원 |
| **🧭 스마트 경로 정규화 & Auto-Locator** | 체크인 로그로부터 VOB 절대 경로를 자동 추적하고, 경로 차이가 있더라도 백그라운드에서 파일 위치를 자동 탐색 |
| **📦 DB & Diff 캐시 통합 ZIP 백업/복원** | `cr_database.json` 메타데이터뿐만 아니라 1.38GB 분량의 소스코드 Diff 캐시 전수(5,454건)를 약 250MB 단일 ZIP 번들로 고속 압축 내보내기/가져오기 지원. 다른 PC에 전달 시 SSH 추가 수집 없이 100% 즉시 사용 |
| **📊 인터랙티브 비주얼 분석 대시보드** | Recharts 기반 월별 유입량, 고객사별 점유율, 상태별 도넛 차트 제공 |
| **✅ 다차원 상세 필터 (교차 선택)** | 프로젝트/상태/고객사/보고자/담당자를 다중 체크박스로 자유롭게 조합, 다른 항목을 체크해도 형제 옵션은 사라지지 않고 카운트만 실시간으로 좁혀짐 |
| **🌗 라이트 / 다크 / 개발자 테마** | 헤더에서 즉시 전환 가능한 3종 테마, 라이트 모드 고대비(High Contrast) 가독성 및 딥 에메랄드 다크 톤 지원 |
| **🧠 멀티 AI 공급자 (OmniRoute / Claude 포함)** | 로컬 NLP / **OmniRoute Gateway** / Custom LLM / Codex / Antigravity / **Claude** 중 선택, SQLite 기반 토큰 자동 감지 및 실시간 모델 목록 연동 |
| **💾 설정 디스크 영구 저장** | 환경설정(`data/settings.json`)이 로컬 디스크에 저장되어 앱 재시작 후에도 SSH/AI 설정이 유지됨 |

---

## 💻 설치 및 실행 방법 (Quick Start Guide)

> **[GitHub Releases 최신 버전 바로가기](https://github.com/HyungdukSeo/E-sim/releases/latest)** 에서 운영체제에 맞는 최신 설치 파일을, **[v1.0.2 Releases](https://github.com/HyungdukSeo/E-sim/releases/tag/v1.0.2)** 에서 초기 데이터 번들을 다운로드할 수 있습니다.

---

### 1️⃣ OS별 설치 파일로 간편 설치 (추천)

#### 🪟 Windows 환경 (원클릭 자동 설치)
1. **설치 파일 다운로드**: [GitHub Releases v1.0.2](https://github.com/HyungdukSeo/E-sim/releases/tag/v1.0.2)에서 **`MantisCRHub-Setup-1.0.2.exe`** (118MB)를 다운로드합니다.
2. **설치 실행**: 다운로드한 설치 프로그램을 실행하면 바탕화면과 시작 메뉴에 바로가기가 생성되며 자동으로 설치가 완료됩니다.
3. **실행**: 생성된 **`Mantis CR Ultra Hub`** 아이콘을 클릭하여 실행합니다.

#### 🍎 macOS 환경 (Apple Silicon M1/M2/M3/M4 전용)
1. **설치 파일 다운로드**: [GitHub Releases v1.0.8](https://github.com/HyungdukSeo/E-sim/releases/tag/v1.0.8)에서 **`Mantis.CR.Ultra.Hub-1.0.8-arm64.dmg`** (146MB)를 다운로드합니다.
2. **설치 실행**: 다운로드한 `.dmg` 파일을 더블 클릭하여 연 후, **`Mantis CR Ultra Hub`** 아이콘을 **`Applications`** 폴더로 드래그 앤 드롭합니다.
3. **실행**: Launchpad 또는 응용 프로그램 폴더에서 앱을 실행합니다.
   * 앱은 Apple 공증(notarization) 없이 ad-hoc 서명으로 배포됩니다. 첫 실행 시 "확인되지 않은 개발자" 경고가 뜨면 **앱 아이콘 우클릭 → 열기** 또는 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**로 한 번만 허용하면 됩니다 (`xattr` 명령 불필요).
   * macOS 상단 **메뉴바(시스템 트레이)에 번개 아이콘이 상주**하며 백그라운드로 작동합니다.
   * **트레이 메뉴**: 🌐 데스크톱 창 열기, 🔄 Mantis 데이터 즉시 동기화, 🟢 서버 상태 모니터링, ⚙️ ClearCase SSH 설정, 🚪 완전 종료

---

### 2️⃣ ⚡ 초고속 구동을 위한 초기 데이터셋 셋업 (Zero-Setup 가이드)

> [!IMPORTANT]
> **신규 PC나 다른 동료의 PC에 설치한 직후**, 원격 서버에 접속하여 7,700여 건의 Mantis CR과 5,400여 건의 소스코드 Diff를 수 시간에 걸쳐 새로 수집할 필요가 없습니다!  
> 릴리즈에 첨부된 **`mantis_db_diff_bundle_2026-09-11.zip`**과 **`settings.json`**을 적용하면 **단 10초 만에 100% 완성된 상태로 즉시 사용**할 수 있습니다.

#### 📥 다운로드 항목 (v1.0.2 Releases에서 다운로드):
* 📦 **`mantis_db_diff_bundle_2026-09-11.zip`** (267MB) : 7,700+건 CR 메타데이터 DB 및 5,454건 소스코드 Diff 캐시 전수 통합 백업 번들
* ⚙️ **`settings.json`** (2KB) : 기본 연동 환경설정 파일

---

#### 📂 적용 방법 A: [데이터 저장 폴더 열기]로 직접 압축 해제 (가장 빠름 & 권장)

1. 앱을 실행한 후 우측 상단 **`[⚙️ 설정]`** 아이콘을 클릭합니다.
2. 하단 데이터베이스 섹션에서 **`[📂 데이터 저장 폴더 열기 (영구 보존)]`** 버튼을 클릭합니다.
   * **Windows 탐색기** 또는 **macOS Finder**에서 앱의 로컬 영구 데이터 폴더가 즉시 열립니다.
   * *(실제 OS별 저장 경로)*:
     * **Windows**: `%APPDATA%\Mantis CR Ultra Hub\data` (또는 설치 경로 내 `data/`)
     * **macOS**: `~/Library/Application Support/Mantis CR Ultra Hub/data`
3. 열린 데이터 폴더에:
   * 다운로드한 **`mantis_db_diff_bundle_2026-09-11.zip`** 파일의 압축을 해당 폴더에 그대로 풉니다.  
     *(압축을 풀면 폴더 내에 `cr_database.json`, `cr_meta.json`, `diff_cache/` 폴더가 위치하게 됩니다.)*
   * 다운로드한 **`settings.json`** 파일을 해당 폴더에 덮어씁니다.
4. 앱 화면을 새로고침(F5 또는 `Cmd+R`)하거나 앱을 재시작하면, **7,700여 건의 CR과 5,454건(100%)의 소스코드 Diff 데이터셋이 즉시 로딩**되어 ClearCase SSH 수집 없이 바로 초고속 검색, Web Diff, AI 심층 분석을 이용할 수 있습니다!

---

#### 📥 적용 방법 B: 앱 내 [외부 DB&Cache 가져오기] 버튼으로 적용

1. 앱 우측 상단 **`[⚙️ 설정]`** 아이콘을 클릭합니다.
2. 하단 데이터베이스 관리 항목에서 **`[📥 외부 DB&Cache 가져오기 (.zip/.json)]`** 버튼을 클릭합니다.
3. 다운로드한 **`mantis_db_diff_bundle_2026-09-11.zip`** 파일을 선택합니다.
4. 고속 바이너리 스트리밍 업로드가 진행되며 압축이 자동 해제되고, 인메모리 DB 및 Diff 캐시 인덱스가 **앱 재시작 없이 실시간으로 리로딩**됩니다.

---

### 3️⃣ 개발자 및 소스코드 직접 실행 가이드 (Advanced)

<details>
<summary><strong>터미널 스크립트 실행 및 직접 빌드 방법 펼치기</strong></summary>

#### macOS / Linux 터미널 스크립트 실행
```bash
# 1. 저장소 클론
git clone https://github.com/HyungdukSeo/E-sim.git
cd E-sim

# 2. 의존성 설치 및 실행
npm install
chmod +x start.sh stop.sh
./start.sh
# 브라우저에서 http://localhost:5173 또는 http://localhost:3001 접속
```

#### Windows 배치 스크립트 실행
```cmd
cd E-sim
start.bat
```

#### 소스에서 직접 설치 패키지 빌드
* **macOS DMG 빌드**: `npm run dist:mac`
* **Windows NSIS Installer 빌드**: `npm run dist:win`

</details>

---

### 4️⃣ 🖥️ 사내 공용 웹서버로 배포하기 (`dev/web` 브랜치)

`server/index.js`는 Electron과 완전히 독립적인 순수 Node/Express 서버이자,
`dist/`를 직접 정적으로 서빙합니다. 각자 PC에 앱을 설치하는 대신, 사내망
서버 한 대에 이 레포를 띄워두고 **브라우저로 여러 사람이 동시에 접속해
쓰는 공용 서비스**로 운영할 수 있습니다. 이 용도의 변경사항(접속자 수/
서버 혼잡도 표시, 동시 접속 트래픽에 맞춘 백그라운드 인덱서 스로틀링 등)은
`dev/web` 브랜치에 모여 있습니다.

<details>
<summary><strong>웹서버 배포 가이드 펼치기</strong></summary>

#### 일반적인 최신 리눅스(Node 18+ 설치 가능)에 배포

```bash
git clone https://github.com/HyungdukSeo/E-sim.git /opt/mantis-cr-hub
cd /opt/mantis-cr-hub
git checkout dev/web
npm install
npm run build        # dist/ 생성
npm run start:web    # build + node server/index.js (포트 3001)
```

상시 구동(systemd)은 `deploy/mantis-cr-hub.service` 참고. 전체 절차와
`USER_DATA_DIR` 등 환경변수 설명은 **[`deploy/README.md`](deploy/README.md)**
문서에 정리되어 있습니다.

#### RHEL 6 계열 등 Node 18+를 못 올리는 레거시 OS에 배포

glibc 2.12처럼 아주 오래된 환경(폐쇄망 전용 서버 등)에는 Node 공식
바이너리도, 최신 Node를 소스로 직접 빌드하는 것도 안 됩니다. 이 경우를
위해 `dev/web` 브랜치에는 **Babel로 서버 코드를 Node 10 호환
CommonJS로 자동 변환하는 빌드 파이프라인**(`npm run build:server-legacy`
→ `dist-server/`)이 포함되어 있습니다.

실제로 사내망 전용 레거시 호스트(RHEL 6.4/glibc 2.12, 외부 인터넷 차단)에
이 방식으로 배포해 운영 중이며, 적용한 디렉토리 구조·환경변수·설치
패키지·SysV init 서비스 등록 절차, 그리고 빌드 과정에서 발견한 문제들
(`matchAll` 미지원, `csv-parse` 서브패스 해석 실패 등)과 그 해결 방법을
**[`deploy/README.md`](deploy/README.md)의 "레거시 OS에 배포하기" 섹션**에
상세히 정리해 두었습니다.

</details>

---

## ⚙️ ClearCase SSH 서버 연동 설정

웹 화면 우측 상단의 **`[⚙️ 설정]`** 아이콘을 클릭하여 SSH 접속 정보를 입력합니다:

* **서버 IP**: `172.16.70.5`
* **포트**: `22`
* **계정(Username)**: `dev`
* **비밀번호**: *(서버 접속 비밀번호)*
* **기본 View 태그**: `hyungduk_view` *(자동 감지 지원)*

> **`[연결 테스트]`** 버튼을 눌러 성공 메시지가 확인되면 설정이 로컬에 안전하게 저장됩니다.

---

## 🏗️ 기술 스택 (Tech Stack)

* **Frontend**: React 18, TypeScript, Tailwind CSS, Lucide Icons, Recharts, Diff (LCS diff algorithm)
* **Backend**: Node.js, Express, `ssh2`, `iconv-lite`, `compression`, `csv-parse`
* **Build Tool**: Vite 6, TypeScript Compiler (`tsc`)
* **Version Control / SCMS**: Rational ClearCase Dynamic MVFS, Mantis BT

---

## 📝 변경 이력 (Changelog)

### Unreleased (dev/mac, main 병합)
* 👁️ **View 변경 이력 탭 신설**: ClearCase setview 이름(예: `hyungduk_view`) → VOB → CR → View 범위 파일 목록 → Diff 모달 드릴다운, 단계 전환에도 유지되는 고정 검색창
* ⚖️ **VOB 비교 탭 신설**: 같은 BASE에서 분기된 두 VOB의 최종 파일 상태를 CR 귀속 파일 합집합 기준으로 비교해 실제 상이 파일만 추출. 백그라운드 작업·진행률 폴링·중지 버튼, A/B 한쪽만 수정 숨기기 필터(둘 다 켜면 충돌 후보만), 기본 접힘 디렉토리 트리/목록 뷰, 공백 전용 차이 무시 Diff 옵션(이 화면 한정)
* ✍️ **Diff 버전별 작성자·날짜 표시**: VobHistoryView / MultiVersionDiffViewer / DiffViewerModal / 크게 보기 모두 체크인 라인에 찍힌 ClearCase View 태그와 날짜 표시 (Mantis 보고자가 아닌 실제 체크인 수행 View). CR 미연결 체크인은 `cleartool lshistory` 폴백으로 복원
* 🔤 **인코딩 자동 판별**: 파일/버전마다 EUC-KR vs UTF-8 자동 판별 + 수동 변경 드롭다운
* 🧹 **버전 체인 정리**: `rmelem` 이후 재생성된 요소의 과거 세대 버전 번호가 현재 체인에 섞여 들어가던 문제 수정
* 🐛 **CR 상세 창 재오픈 수정**: 닫은 뒤 늦게 도착한 fetchCRDetail 응답이 창을 다시 열던 문제 수정
* 🗂️ `data/cr_meta.json` 추적 해제(.gitignore)

### v1.0.8
* 📦 **비-CR 레코드 전용 상세 뷰**: `VOB 생성` / `Package 제작` / `장애내역` 프로젝트 항목은 CR 뷰 대신 전용 RecordDetailView로 표시 (기준 VOB → 생성 VOB, 생성 위치, Trigger, VOB 계보 History 타임라인, 패키지 용도/제품/대상 VOB/관련 CR/제작요청사항/File 등)
* 🔁 **Mantis 갱신 무한 반복 수정**: administrator 작성 항목(예: 16096) 상세 뷰에서 `Mantis 갱신`이 계속 돌고 X로 닫아도 다시 열리던 문제 수정 (레코드당 1회 자동 조회, Check-in Log 없는 프로젝트는 파일 수집 면제)
* 🏷️ **ID 접두어 원래 이름 표기**: 카드/목록/유사 CR/비교/AI Agent/상세 헤더에서 `crdb #0016126`, `nqadb #…`(체크인 로그 태그 기준, 없으면 XIP G3·X-XIC → nqadb), `vob #0016096`, `Package 제작 #…`, `장애내역 #…` 로 표시
* 🧹 **기존 DB 제목 마이그레이션**: 서버 기동 및 DB import 시 VOB 생성/Package 제작 레코드 제목 재파싱 (`[완료]` 단계 표기가 고객사로 잡히던 문제, `[완료]LGU+시내]` 식 괄호 누락 복구, 점 포함 VOB 이름 인식)
* 🌳 **VOB 계보 연동**: 레코드 상세 뷰의 `VOB 변경 이력` / `계보 트리에서 보기` 버튼으로 해당 VOB에 포커스된 화면으로 이동

### v1.0.7
* 🔄 **Mantis 갱신 시 작성 내용·첨부파일 재수집**: 동기화에서 CR 변경이 감지되면 상세 정보를 다시 스크랩하도록 표시하여, 수집 이후 추가된 첨부파일과 원인분석/보완내역/소스변경사항 등 작성 내용이 File View에 반영
* 🧾 **실시간 조회 시 CR 기본 필드 동기화**: `Mantis 갱신` 시 제목/상태/담당자/보고자/최종 갱신일도 함께 반영 (제목 변경 시 고객사·VOB·모듈 태그 재파싱)
* 🌳 **VOB 계보 트리 뷰**: Base → Derived VOB 계층 트리, 검색 드롭다운 및 라이트/다크 테마 지원
* 🍎 **macOS ad-hoc 서명**: electron-builder afterPack 단계에서 번들 전체를 ad-hoc 서명하여 `xattr` 없이 우클릭 → 열기만으로 실행 가능
* 🧱 **CR 파일 트리 계층화 및 강제 텍스트 수집 허용목록**, **Diff 캐시 중복 실행 방지**

### v1.0.6
* 🧠 **고차원 AI 지식 파이프라인 및 소스코드 AST 함수 심볼 추출 구축**:
  * **수정 함수 심볼 자동 추출**: Unified Diff로부터 변경된 함수/메서드 시그니처(`modifiedFunctions`)를 정밀 추출하여 파일 메타데이터에 등록
  * **Mantis 상세 본문 수집 확장**: 단순 제목 외에 버그 증상, 원인, 재현 절차(`description`, `stepsToReproduce`) 수집 파이프라인 보강
  * **고차원 트러블슈팅 지식(AI Knowledge) 영구 캐시**: 상용 Agent를 통한 증상(symptoms), 근본 원인(rootCause), 점검 포인트(checkPoints) 사전 추출 및 무손실 캐시 저장
  * **자연어 질문 로컬 NLP 매칭 대폭 강화**: 한국어 조사/어미 분리 정규화 및 증상/원인 가중치 매칭으로 "SSW에서 GUI 팝업이 안 뜰 때 확인 위치" 등 고차원 트러블슈팅 질의에 정확도 800+점 매칭 달성
* 🔌 **신규 AI 지식 생성/배치 API 엔드포인트 신설**: `/api/ai/knowledge/generate`, `/api/ai/knowledge/batch`

### v1.0.5
* 🔧 **다중 버전 SSH 조회 시 커넥션 풀 고갈로 인한 타임아웃 수정**: 파일 하나의 버전을 여러 개(예: 5개) 한번에 조회할 때 필요한 커넥션 수를 한꺼번에 요청해 풀 최대치(호스트당 3개)를 초과 → 자신이 점유한 커넥션 반환을 기다리며 15초 타임아웃으로 실패하던 문제 해결. 이제 풀 용량만큼 배치로 나눠 순차 조회하고, 각 커넥션을 배치 전체가 아닌 자기 작업 완료 즉시 반환

### v1.0.4
* 🎨 **VOB 변경 이력 - 버전 비교 화면을 좌우 스크롤 비교 뷰로 전면 개편**: 파일 항목을 펼치면 읽기 어려운 unified diff 텍스트 대신, 전체 버전 이력(0~최신)을 좌우 스크롤로 나란히 비교하는 화면이 별도 버튼 없이 펼치는 즉시 표시됨 (ClearCase에서 전체 버전을 병렬 조회)

### v1.0.3
* 🆕 **VOB 변경 이력 메뉴 신설**: CR 번호와 무관하게 VOB(ClearCase 최상위 소스 저장소) 단위로 코드 변경 흐름을 시간순으로 탐색. VOB 목록/검색, 캐시된 CR 즉시 표시, 미수집 CR은 "아직 수집 안됨" 배지와 우선 수집 요청 지원
* 🆕 **파일 버전 다중 비교(3-4-7-8 형태)**: 한 CR에서 같은 파일을 여러 번 체크인한 경우, 해당 파일의 모든 버전을 좌우 스크롤로 한 화면에서 비교하는 `버전 N개 한번에 비교` 기능 추가
* 🔧 **파일-버전 매칭 로직 수정**: 서로 다른 VOB에 동일한 이름의 파일이 있을 때(예: `CsbUtil.c`) 체크인 로그 매칭이 파일명만으로 비교되어 엉뚱한 CR의 버전 이력이 섞여 들어가던 문제 해결 (VOB 전체 경로 기준으로 정밀 매칭)

### v1.0.2
* 📦 **전체 DB & Diff 캐시 통합 ZIP 백업/복원 (`DB&Cache 내보내기`)**:
  * Mantis CR 메타데이터 DB와 1.38GB 분량의 소스코드 Diff 캐시 전수(5,454건)를 약 250MB 단일 ZIP 번들로 고속 압축 내보내기 및 스트리밍 가져오기 지원
  * 다른 PC의 `데이터 저장 폴더 열기`에 직접 압축을 풀거나 `외부 DB&Cache 가져오기`로 업로드하면, ClearCase SSH 추가 수집 없이 즉시 100% 동일하게 구동
* 🧠 **전체 6대 AI 공급자(로컬/OmniRoute/Custom/Codex/Antigravity/Claude) 전수 심층 분석 지원**:
  * **로컬 엔진(사내 보안 격리 모드)**: 외부 인터넷 및 LLM API 연결 없이도 자체 정적 분석 엔진(휴리스틱/AST Diff 파서)이 소스코드 변경점을 직접 파싱하여 4대 섹션(목적 및 원인, 파일별 코드 변경점 상세, 잠재적 부작용/헤더/SQL/동시성 위험도, 테스트 권고사항)을 완전하게 생성
  * **복수 CR 교차 비교 전수 지원**: 2~3개 CR 선택 시 로컬 엔진 및 모든 AI 공급자가 공통 수정 파일 분석표와 변경 흐름, 충돌 위험도 비교 리포트를 즉시 생성
  * **무중단 스마트 폴백(Smart Fallback)**: 외부 AI 공급자(Claude, Codex, Antigravity, OmniRoute 등) 일시적 장애 시에도 단순 텍스트 안내가 아닌 로컬 심층 분석 엔진이 작동하여 즉시 완전한 분석 리포트 제공
* 🤖 **OmniRoute / Claude 등 멀티 AI 안정성 강화 & Null-Byte 오류 완전 해결**:
  * 바이너리 파일(`.so`, `.a`, `.o`, `.bin` 등) 및 널 바이트(`\0`)가 포함된 Diff 데이터를 자동으로 감지·정제(Sanitize)하여 `child_process.spawn` 오류로 인한 로컬 모드 자동전환 현상 원천 해결
  * macOS GUI 환경(Electron)에서 NVM Node 경로 및 로컬 CLI 경로(`~/.local/bin`, `/opt/homebrew/bin` 등)를 자동 보정하여 Claude, Codex, Antigravity CLI 구동 100% 보장
  * Claude CLI 바이너리 절대 경로 우선 탐색 및 CLI 실패 시 로컬 토큰(`~/.claude/.credentials.json`, Keychain)을 통한 Anthropic REST API 2차 자동 복구 지원
  * 대용량 소스코드 Diff 분석을 위한 AI 엔진 타임아웃 180초 확장
* 🤖 **OmniRoute 토큰 자동 감지 및 401 자동 복구 Fallback**:
  * 로컬 SQLite(`~/.omniroute/storage.sqlite`)에서 API 키 자동 추출
  * `CHANGEME`, `sk-omniroute` 등 플레이스홀더 키 자동 정화 및 401 인증 실패 시 로컬 토큰으로 자동 재시도 복구 탑재
* 🎨 **라이트 모드 고대비(High Contrast) UI 전면 개선**:
  * 라이트 테마(베이지/페이퍼)에서 미선택 버튼 텍스트가 배경에 묻히던 현상 해결 (`text-neutral-900` 딥 블랙 및 볼드 적용)
  * `OmniRoute`, `Antigravity` 등 긴 라벨 텍스트의 말줄임(`truncate`) 현상 방지 및 인덱싱 통계 카드 명도 강화
* 🎯 **Diff 데이터셋 인덱싱 분자/분모 정밀화 및 Update 트리거 개선**:
  * 5,454개 유효 대상 CR 기준 캐시 수를 정확히 매핑하여 `5454 / 5454 (100%)`로 일치
  * Mantis 동기화 시 신규 추가/수정된 CR이 있을 때만 diff 수집 큐에 등록하여, 변경사항 없는 일반 Update 시 100% 완료 상태 유지
* 🌐 **ClearCase VOB 서버 다중 연동 & 지능형 자동 폴백(Fallback)**: 복수 ClearCase 서버 등록 지원, 1차 서버에 VOB/소스가 없을 경우 2차/3차 서버를 백그라운드에서 순차 자동 탐색하여 Diff 표시
* 🔄 **백그라운드 Diff 데이터셋 무인 자동 갱신**: 신규 CR 유입뿐만 아니라 Mantis에서 소스코드나 체크인 로그가 수정된 기존 CR도 스스로 감지하여 최신 소스코드로 자동 재수집 및 갱신(Auto-Refresh)
* ⚡ **Diff 데이터셋 인덱서 10개 초초고속 병렬 워커 풀 지원**: 최대 10개 동시 수집 지원 (고성능 병렬 다운로드)
* 🏷️ **Diff 뷰어 내 출처 서버 뱃지 표시**: 다중 서버 환경에서 어느 ClearCase 서버에서 소스를 찾아왔는지 상단에 직관적 안내

### v1.0.1
* ✅ **다차원 상세 필터 버그 수정**: 체크박스가 클릭되지 않던 문제 및 하나를 선택하면 다른 옵션이 사라지던 문제 해결 (교차 필터링 정상화)
* 🧠 AI 공급자에 **Claude(Anthropic)** 추가, Codex/Antigravity/Claude 3대 에이전트의 실시간 모델 목록 연동
* 💾 환경설정 로컬 디스크(`data/settings.json`) 영구 저장/로드
* 🌗 라이트/다크/개발자 테마 스위처 및 가독성 개선 (딥 에메랄드·포레스트 그린 톤)
* 🔧 SSH 파일 비교 시 이전/현재 버전을 별도 SSH 커넥션으로 분리하여 좌측(이전 버전)이 항상 비어 보이던 문제 해결
* 🔧 진단용 Diff 캐시를 실제 LRU 정책으로 교정, 포트 점유 프로세스 강제 종료 시 프로세스 이미지 검증 추가

### v1.0.0
* 🚀 최초 릴리스: ClearCase 실시간 Web vimdiff, 7,700+건 포터블 DB, AI 에이전트 허브, 통계 대시보드

---

## 📄 라이선스 (License)

본 프로젝트는 사내 Mantis CR 분석 및 ClearCase 형상관리 생산성 혁신을 위해 제작되었습니다.  
Copyright © 2026 Mantis CR Ultra Hub Team. All rights reserved.
