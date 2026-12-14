# 3D 에셋 관리

브리지가 `assets/runtime/`을 `/assets/`에서 제공한다. 현장에서 사용하는 URL은 예를 들어 `/assets/hbm/tc-bonder.glb`다. 배포 파일은 GLB 299개, 아바타 카탈로그 JSON 1개, 썸네일·테마·방진복 동작 미리보기 WebP 40개다. 서비스 실행과 기본 에셋 검증에는 Blender가 필요하지 않다.

| 경로 | 용도 |
| --- | --- |
| `assets/runtime/` | 실제 배포 파일. `characters/`, `furniture/`, `instruments/`, `pkg/`, `hbm/`, `reltest/`, `metrology/`, `seasons/` 하위 디렉터리 |
| `assets/sources/` | 빌드에 쓰는 원본 GLB와 텍스처. 외부 팩마다 원문 `License.txt` 보관 |
| `assets/tools/sources.json` | 외부 출처, 파일별 SHA-256, 제작 프로그램과 배포 경로 |
| `assets/tools/` | 조합 레시피, Blender Python 스크립트, Meshopt 패커와 독립 npm 잠금 파일 |
| `packages/world/data/office.json` | 배포 기본 현장의 배치와 장비 크기 |
| `assets/THIRD_PARTY_ASSETS.md` | 원작자, 라이선스와 모델별 변경 내역. 웹 배포본은 `/asset-credits.html` |

## 배포 파일 검증

저장소 루트에서 다음 명령을 실행한다. Node.js 기본 모듈만으로 원본 81개와 배포 파일 340개의 SHA-256을 검사한다. 파일 누락, 체크섬 변경, 명세에 없는 배포 파일이 있으면 실패한다.

```sh
node assets/tools/verify.mjs
```

원본을 수정하거나 새 파일을 배포할 때는 모델·라이선스와 변경 내역을 검토한 뒤 `sources.json`을 함께 갱신한다. `authored.files`의 의상·소품·동작 파일은 `sources/characters/meshopt/`와 `runtime/characters/`에 같은 바이트로 들어간다. 외부 팩의 원본 라이선스는 원본과 함께 보관한다. 크레디트 문서와 웹 페이지는 `credits.mjs`로 동시 생성한다. 웹 글꼴의 원문 라이선스는 `apps/web/public/IBM-Plex-LICENSE.txt`에 있다.

## 조합 모델과 원본 복구

```sh
npm --prefix assets/tools ci
npm --prefix assets/tools run build -- office-chair airlock
npm --prefix assets/tools run build -- characters
node assets/tools/verify.mjs
```

빌드 대상 이름을 생략하면 모든 레시피 모델과 에어샤워를 생성하고 자체 제작 캐릭터 세트를 복사한다. 원본이 누락됐을 때는 Git에서 복원하거나 `npm --prefix assets/tools run fetch-sources -- airlock`처럼 팩 이름을 지정해 복구한다. 이 명령은 `assets/.cache/`의 다운로드 원본 또는 등록된 URL을 사용하며 SHA-256이 맞는 파일만 복구에 쓴다.

## Blender 제작과 패킹

Blender 4.5에서 모델을 미터 단위로 만들고, GLB의 로컬 +Y가 위를 향하게 바닥 중앙에 원점을 둔다. 각 제작 스크립트가 임시 폴더에 GLB를 내보내고 패커가 크기·재질·애니메이션을 확인한 뒤 `assets/runtime/`에 배포 파일을 쓴다. 예를 들어 HBM 장비를 다시 만들 때 다음 명령을 사용한다.

```sh
raw=$(mktemp -d)
blender -b --factory-startup --python-exit-code 1 -P assets/tools/hbm-equipment.py -- "$raw"
node assets/tools/pack-instruments.mjs "$raw" hbm
node assets/tools/verify.mjs
```

| 모델 | Blender 스크립트 | 패커와 인수 |
| --- | --- | --- |
| 분석 설비 7종 | `fab-instruments.py` | `pack-instruments.mjs RAW instruments` |
| 후공정 장비 12종 | `pkg-equipment.py` | `pack-instruments.mjs RAW pkg` |
| 매거진과 웨이퍼 프레임 카세트 | `pkg-carriers.py` | `pack-instruments.mjs RAW carriers` |
| HBM 장비 11종 | `hbm-equipment.py` | `pack-instruments.mjs RAW hbm` |
| 메모리 테스트·신뢰성 장비 17종 | `reltest-equipment.py` | `pack-instruments.mjs RAW reltest` |
| 후공정 · HBM 계측 장비 12종 | `metrology-equipment.py` | `pack-instruments.mjs RAW metrology` |
| 사계절 장식, 마스코트 인형과 조각상 | `office-seasons.py` | `pack-seasons.mjs RAW` |
| 인물 피규어 2종 | `trump-figure.py` | `pack-figures.mjs RAW` |
| 사무실 가구 20종과 스피드 게이트 | `office-furniture.py` | `pack-furniture.mjs RAW [출력 폴더]` |

여기서 `RAW`는 해당 팩만 내보낸 폴더다. 캐리어는 `Payload01`부터 `Payload08`까지의 노드를 보존한다. 에어샤워 모델은 문 노드 `door_front`, `door_back`을 사용한다.

`deskScreen`, `glassPartition`, `acousticPartition`, `planterPartition`의 받침을 포함한 수평 크기가 기본 배치의 충돌 영역이다. `speedGate.glb`는 바닥 중심이 원점이고 통행 방향은 로컬 Z축이다. `Open` 클립의 첫 프레임에서 두 날개가 닫히고 마지막 프레임에서 84도씩 열린다.

## 장비의 외장과 작업 위치

PKG, HBM, 테스트·신뢰성 장비 40대와 계측 장비 12대는 `pkg-equipment.py`의 공통 캐비닛을 사용한다. 각 GLB의 상한은 90,000바이트다. `Body`는 받침대·조작반을, `mechanism_*`는 고정·가동 기구를 담는다. `Work` 클립은 가동 기구를 구동한다. 신호탑의 상태등 재질은 `pkg-signal`이다.

패널·유리·프레임 노드 이름은 각각 `housing_panel_`, `housing_glass_`, `housing_frame_`으로 시작한다. 뒤에 붙는 `front`는 작업자 쪽 로컬 +Z, `right`는 +X, `roof`는 +Y다. 반대 면에는 `back`, `left`를 쓴다. 가벼운 색의 유리 지붕과 측면 창은 위에서 내려다봐도 기구를 식별할 수 있게 한다.

화면 설정의 **설비 내부 보기**는 `office.json`의 `display.housingCutaway`에 저장한다. 기본값 `working`은 카메라 쪽 면을 흐리게 하고, 선택·호버·작업 중인 장비의 외장을 약 20% 불투명도로 표시한다. `always`는 모든 장비에서 내부를 보이고, `off`는 GLB의 원래 재질을 표시한다. 이전 현장 파일에서 이 값이 생략되면 기본값을 적용한다.

현장 꾸미기의 **계측** 그룹에는 3D 범프 광학 검사기, 섀도 모아레, C-SAM, 백색광 간섭계, 접촉식 좌표 측정기, 박막 타원편광계, 다이 전단 및 와이어 인장 시험기, SEM·EDX, 단면 연마기, X선 라미노그래피, TSV 적외선 투과 계측기가 있다. 이 장비들은 작업자 방문 위치와 `metrology` 태그를 가지며 `oht: false`다. 기본 활동 규칙은 휨·두께·초음파·X선·접합 강도 작업을 해당 계측기에 배정한다. 공정 장비의 OHT 적재부를 수정할 때는 운반구가 선회한 방향까지 고려해 전체 하강 공간을 확보한다. 장면 패키지의 `equipment-assets.test.mjs`가 실제 압축 모델과 가동 동작으로 간섭을 검사한다.

## 캐릭터와 방진복

`assets/runtime/characters/avatar-catalog.json`은 배역 프리셋 20개, 파츠, 염색 슬롯, 썸네일 순서를 정의한다. 파츠 GLB 130개는 같은 19개 조인트와 소품 부착점을 공유한다. `animations.glb`에는 59개 클립이 있다. 방진복을 갈아입는 시점은 착용·탈의 클립의 `extras.suitSwapFrame`을 24로 나눈 초다.

```sh
node assets/tools/avatar/pack.mjs --check
```

이 검사는 에셋 도구의 npm 의존성을 사용해 파츠의 바인드 행렬, 색상 슬롯, 해시, 용량을 확인한다. 전체 파츠·썸네일의 배포 한도는 2.5 MB다. 원본 패턴부터 다시 제작하려면 기존 캐릭터 제작 키트를 `CHARACTER_KIT`로 지정하고 Blender 4.5에서 `bash assets/tools/avatar/build.sh atlas`를 실행한다. `BLENDER`로 실행 파일, `AVATAR_SCREENSHOTS`로 작업 시트 출력 폴더를 바꿀 수 있다. 웹과 에셋 제작 의존성, Playwright Chromium이 설치된 환경에서는 `node assets/tools/gowning/preview.mjs`로 배포 동작에서 5종의 착용 미리보기를 생성한다.

## 인물 피규어

[백악관 공식 인물 사진](https://www.whitehouse.gov/presidents/donald-j-trump/)을 시각적으로 참고해 머리카락, 얼굴, 양복과 받침을 Blender의 메시로 직접 조형했다. 사진과 외부 텍스처를 모델에 포함하지 않는다. 두 GLB는 관절이나 동작 클립이 없는 고정형 소품이다.

`trump-desk`는 받침 포함 높이 0.48m이며 책상·테이블에 놓으면 상판에 맞춰진다. `trump-floor`는 구두 밑이 원점인 1.82m 전시용이다. 계절별 자동 배치에서 제외하며, 사용자가 배치한 피규어는 연중 표시한다. 카탈로그의 크기와 배치 영역은 `packages/world/src/seasonal-items.ts`에 있다.

```sh
npm --prefix assets/tools ci
raw=$(mktemp -d)
blender -b --factory-startup --python-exit-code 1 -P assets/tools/trump-figure.py -- "$raw" --source
node assets/tools/pack-figures.mjs "$raw"
node assets/tools/verify.mjs
```

`--source`는 부품을 개별 편집할 수 있는 Blender 파일도 임시 폴더에 저장한다. 같은 생성기에 `--proof`를 주면 여러 방향의 정지 이미지를 렌더링한다. 패커는 압축한 GLB와 투명 썸네일만 `assets/runtime/seasons/`에 배포하고 `sources.json`의 `figures` 항목을 갱신한다.

## 사무실 테마와 마스코트

**화면 · 제목 → 사무실 테마**는 기본, 봄, 여름, 가을, 겨울(크리스마스), 자동을 지원한다. 자동 모드는 브리지의 현지 달력을 사용한다. 봄은 3월, 여름은 6월, 가을은 9월, 겨울은 12월부터다. 기존 현장은 기본 테마로 열린다. 테마 의상과 마스코트 인형은 각각 끌 수 있다.

책상·라운지·회의실·입구·창가 장식은 현재 현장의 앵커로부터 생성한다. 같은 소품은 인스턴스로 묶고, 모델 색은 정점에 저장한다. 조각상은 새 기본 현장의 로비에 있는 일반 가구이며 **공간 꾸미기 → 마스코트**에서 다시 배치할 수 있다. 두 마스코트의 결합 전 Blender 원본은 `assets/sources/seasons/`에 있다. 계절 옷의 패턴과 머리 장식은 `assets/tools/avatar/seasons.py`에서 제작하고 위 아바타 빌드로 썸네일과 함께 갱신한다. 방진복은 에이전트가 저장한 원래 상의의 유니폼과 염색을 사용한다.
