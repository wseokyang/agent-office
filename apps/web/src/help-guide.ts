// 도움말과 투어 문구를 함께 관리한다. screens의 첫 번째 일치 항목이 해당 화면 안내가 된다.
type GuideTopic = { title: string; description?: string; screens?: string[]; link?: string }
const topics: GuideTopic[] = [
  { title: '질문하기', screens: ['/'],
    description: '사이드바에서 새 대화를 누르고 조사할 내용을 입력하세요. Enter로 보내고 Shift+Enter로 줄을 바꿉니다. 처음 보낼 때 관리자 로그인이 필요합니다.' },
  { title: '실행 엔진과 외부 질문', screens: ['/'],
    description: '사이드바의 실행 엔진 선택에서 OpenCode, Open WebUI, Hermes를 전환합니다. 외부 질문을 보려면 연결 방법 및 설치 파일에서 필터 또는 플러그인을 받아 해당 플랫폼에 설정하세요. 새 질문 따라가기가 켜져 있으면 접수할 때 담당자를 비춥니다. 대화 원문은 원래 플랫폼에서 확인하세요.' },
  { title: '파트 칩과 질문 라우팅', screens: ['/settings/routing'], link: '/settings/routing',
    description: '질문 입력창 아래에서 담당 파트와 선택 이유를 확인하거나 담당을 직접 바꿀 수 있습니다. 관리자 설정의 라우팅에서 배분 방식을 선택하세요. 규칙을 쓰는 방식에서는 HBM 질문을 S.PKG 파트로 바로 보낼 수 있습니다.' },
  { title: '3D 현장과 위치 보기', screens: ['/scene'],
    description: '사무실 또는 팹을 눌러 공간을 이동하세요. 조사 기록을 고른 뒤 위치 보기를 누르면 해당 직원이나 설비로 이동합니다. 위치 보기 옆 화살표에서 직접 장소를 고를 수도 있습니다.' },
  { title: '사무실 생활과 마스코트', screens: ['/scene'],
    description: '발바닥 버튼에서 삼색 고양이, 웰시코기, 배달 로봇, 웨이퍼 요정을 선택하세요. 함께하기로 현장에 데려오고, 간식 주기·놀아 주기·쓰다듬기로 성장시킵니다. 이름과 장식 색, 함께 다닐 직원도 정할 수 있습니다.' },
  { title: '직원 성격과 관계', screens: ['/scene'],
    description: '사무실 생활 또는 직원의 활동 패널에서 성격을 선택하세요. 보관된 위임이 성공한 질문을 동료별로 세어 인사·대화·응원에 반영합니다. AI의 프롬프트와 권한은 유지됩니다.' },
  { title: '직원 옷장', link: '/settings/agents',
    description: '에이전트의 외형 · 자리에서 8가지 스타일을 미리 보세요. 의상만 변경하면 얼굴과 머리 모양을 유지합니다. 선택 전으로 되돌리거나 에이전트 저장으로 확정하세요.' },
  { title: '조사 다시 보기', screens: ['/replay'],
    description: '사이드바의 대화 옆 ↺ 또는 리포트의 기록을 선택하세요. 하이라이트는 주요 장면을 최대 30초 안에 보여 줍니다. 이전·다음 장면으로 이동하거나 단계 막대를 움직여 일반 재생으로 돌아가세요.' },
  { title: '질문 경로와 자동 카메라', screens: ['/scene'],
    description: '카메라 버튼을 켜면 질문을 맡은 직원과 도구를 따라갑니다. 직접 화면을 움직이면 추적이 멈춥니다. 운반함 번호나 현장 아래 질문 경로를 눌러 위임과 결과 전달을 확인하세요. 하이라이트로 다시 보거나 운반함과 반응 표시를 끌 수 있습니다.' },
  { title: '회의실 대시보드와 문서 라이브러리', screens: ['/scene'],
    description: '회의실 화면을 눌러 대화별 그래프를 확인하세요. 서가에서 리포트와 문서를 찾고, 근거 보드 또는 답변의 근거 버튼에서 도구 호출과 참고 파일을 볼 수 있습니다. 키보드와 터치로는 현장 자료 메뉴에서도 열 수 있습니다.' },
  { title: '채팅과 산출물',
    description: '조사 기록에서 질문, 답변, 도구 호출을 시간순으로 봅니다. 파일이 생기면 답변의 파일 카드에서 열거나 내려받으세요. 조사 기록 위의 산출물을 펼치면 대화 전체의 파일을 모아 볼 수 있습니다.' },
  { title: '리포트', screens: ['/reports'], link: '/reports',
    description: '사이드바에서 리포트를 열고 기준 날짜와 일간 또는 주간 집계 기간을 고르세요. 질문이나 실패 기록을 누르면 해당 시점의 조사를 다시 볼 수 있습니다.' },
  { title: '도구 통계', screens: ['/stats'], link: '/stats',
    description: '사이드바에서 도구 통계를 열고 조회 기간을 정하세요. 도구별, 장비별 또는 에이전트별로 묶어 호출 수와 실패율을 확인할 수 있습니다.' },
  { title: '사무실 테마', screens: ['/theme'], link: '/theme',
    description: '왼쪽 메뉴에서 계절 테마, 테마 의상, 마스코트 인형과 시간대를 확인하세요. 관리자가 선택하면 현장에 바로 적용됩니다. 자동 테마는 브리지의 계절을 따르고, 자동 시간대는 브라우저의 현지 시각과 지정한 일출·일몰 시각을 사용합니다. 3D 현장의 시간대 메뉴에서는 내 화면만 바꿀 수 있습니다.' },
  { title: '알림', screens: ['/settings/notifications'], link: '/settings/notifications',
    description: '현장 헤더의 벨에서 최근 알림을 확인하세요. 답변 알림의 대화 열기를 누르면 해당 질문으로 이동합니다. 받을 채널과 알림 규칙은 관리자 설정에서 고르세요.' },
  { title: '프로젝트 폴더 열기', screens: ['/settings/projects'], link: '/settings/projects',
    description: '관리자 설정의 프로젝트에서 찾아보기를 눌러 서버 컴퓨터의 폴더를 고르거나 절대 경로를 입력하세요. 폴더 열기를 누르면 해당 프로젝트에서 opencode가 시작됩니다.' },
  { title: '에이전트 만들기와 외형', screens: ['/settings/agents', '/settings'], link: '/settings/agents',
    description: '에이전트의 이름, 소속 파트, 모델과 시스템 프롬프트를 입력하세요. 외형 · 자리에서 모습과 자리를 고르고, MCP 서버나 스킬을 선택한 뒤 에이전트 저장을 누르세요.' },
  { title: '조직 · 파트', screens: ['/settings/organization'], link: '/settings/organization',
    description: '파트 이름과 색상, 구성원, 파트장, 담당 팹 라인을 관리하세요. 저장하면 팀 리더의 파트 목록과 위임 대상도 갱신됩니다.' },
  { title: '스킬 등록과 연결', screens: ['/settings/capabilities', '/settings/skills'], link: '/settings/capabilities?tab=skills',
    description: '통합 도구의 스킬 탭에서 SKILL.md를 만들거나 가져오세요. 에이전트 편집에서 스킬 추가를 열어 원하는 항목을 켠 뒤 저장하세요.' },
  { title: '기본 팀 만들기', screens: ['/settings/agents', '/scene'], link: '/settings/agents',
    description: '현장이나 에이전트 설정에서 기본 팀 만들기를 선택하세요. 관리자가 파일 목록을 확인하면 팀 리더와 파트별 최대 5명의 구성원을 배치합니다. 기존 에이전트 파일은 보존합니다.' },
  { title: '권한', screens: ['/settings/permissions'], link: '/settings/permissions',
    description: '관리자 설정의 권한에서 프로젝트의 도구 사용 규칙을 편집하고 권한 저장을 누르세요. 개별 에이전트의 규칙은 에이전트 편집 화면에서 설정할 수 있습니다.' },
  { title: '공간 꾸미기', screens: ['/settings/space'], link: '/settings/space',
    description: '공간 종류와 위치 지정을 고르고 지도에 대각선으로 드래그해 방을 그리세요. 새 사무실은 기존 바닥 옆에 그립니다. 사무실 외벽에는 창문이 자동 배치됩니다. 직접 옮기거나 삭제한 창문의 원래 자리는 비워 둡니다.' },
  { title: '인물 피규어 배치', link: '/settings/space',
    description: '공간 꾸미기의 가구·설비에서 피규어를 고르세요. 트럼프 탁상 피규어는 책상이나 테이블에, 전시 피규어는 빈 바닥에 놓습니다. 크기 배율과 방향을 조정한 뒤 저장하세요.' },
  { title: '가구·설비 정밀 배치', link: '/settings/space',
    description: '카탈로그에서 가구를 선택하고 연속 배치로 여러 개를 놓을 수 있습니다. 가구를 선택해 좌표 입력에서 X·Z와 각도를 입력하거나 방향키로 옮기세요. Shift로 여러 가구를 선택하고 R로 회전합니다. 배치 저장을 눌러 적용하세요.' },
  { title: '레이아웃 만들기', screens: ['/settings/space?wizard'], link: '/settings/space?wizard=1',
    description: '공간 꾸미기에서 레이아웃 만들기를 열어 파트, 회의실, 라운지와 생산 라인을 정하세요. 미리보기에서 동선을 확인한 뒤 배치 적용을 누르고 편집기에서 배치를 저장하세요.' },
  { title: '기본 배치 적용', link: '/settings/space',
    description: '공간 꾸미기에서 기본 배치 적용을 열어 대상 공간과 프리셋을 고르세요. 미리보기에서 교체될 항목을 확인하고 적용한 뒤 편집기에서 배치를 저장하세요.' },
  { title: 'OHT 라인 최적화', link: '/settings/space',
    description: '공간 꾸미기에서 OHT 라인 최적화를 열고 팹 전체나 베이를 고르세요. 기존 경로와 최적화 경로를 비교한 뒤 최적화 적용을 누르고 배치를 저장하세요.' },
  { title: '애니메이션', screens: ['/settings/animations', '/settings/activities'], link: '/settings/animations' },
  { title: '화면과 제목', screens: ['/settings/display'], link: '/settings/display',
    description: '관리자 설정의 화면 · 제목에서 회사 표지와 화면에 표시할 이름, 작업 말풍선을 조정하세요. 변경 저장을 누르면 현장에 적용됩니다.' },
  { title: '공개 범위', screens: ['/settings/privacy'], link: '/settings/privacy',
    description: '관리자 설정의 공개 범위에서 대화 공개를 켜거나 끈 뒤 변경 저장을 누르세요. 끄면 질문과 응답, 조사 기록의 내용을 관리자로 로그인한 뒤 읽을 수 있습니다.' },
  { title: '연결과 모델', screens: ['/settings/connections'], link: '/settings/connections',
    description: '관리자 설정의 연결 · 모델에서 현재 프로젝트의 공급자와 사용할 모델을 확인하세요.' },
  { title: 'MCP 서버', screens: ['/settings/capabilities', '/settings/mcp'], link: '/settings/capabilities?tab=mcp',
    description: '통합 도구의 MCP 서버 탭에서 서버를 등록하고 행을 펼쳐 도구를 확인하세요. 전역 사용을 끄면 모든 에이전트에서 해당 항목을 사용할 수 없습니다.' },
]

export function guideScreen(path: string) {
  const url = new URL(path, 'http://localhost')
  if (url.pathname.startsWith('/replay/')) return '/replay'
  if (url.pathname === '/settings/space' && url.searchParams.has('wizard')) return '/settings/space?wizard'
  return url.pathname.replace(/\/$/, '') || '/'
}
export function searchGuide(path: string, query: string) {
  const screen = guideScreen(path)
  const words = query.trim().toLowerCase().split(/\s+/)
  return topics.filter(topic => {
    const text = [topic.title, topic.description].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  }).sort((a, b) => Number(!!b.screens?.includes(screen)) - Number(!!a.screens?.includes(screen)))
}

export type TourKind = 'viewer' | 'admin'
export type TourStep = { title: string; description: string; anchor: string; view?: 'record' | 'scene' | 'sidebar' }
export const tourTitles = { viewer: '첫 방문 투어', admin: '관리자 투어' }
export const tourSteps: Record<TourKind, TourStep[]> = {
  viewer: [
    { title: '새 대화에서 질문하기', description: '새 대화를 누르고 질문을 입력하세요. 이전 대화를 선택하면 그 기록에 이어서 질문할 수 있습니다.',
      anchor: '.sidebar .new, .compose textarea', view: 'record' },
    { title: '담당 파트 확인하기', description: '질문 담당 파트와 선택 이유를 이 칩에서 확인하세요. 파트 이름을 누르면 다른 파트를 지정할 수 있습니다.',
      anchor: '.route-chip label', view: 'record' },
    { title: '3D 현장 둘러보기', description: '사무실과 팹에서 직원의 움직임을 살펴보세요. 위치 보기로 특정 사람이나 설비를 바로 찾을 수 있습니다.',
      anchor: '.workspace .site', view: 'scene' },
    { title: '채팅과 산출물 보기', description: '조사 기록에서 답변과 도구 호출을 확인하세요. 생성된 파일은 답변 카드와 산출물 목록에서 열 수 있습니다.',
      anchor: '.chat-thread', view: 'record' },
    { title: '리포트 확인하기', description: '리포트를 열면 일간·주간 질문과 조사 결과를 볼 수 있습니다. 기록을 선택해 당시 작업을 재생하세요.',
      anchor: '.sidebar a[href$="/reports"]', view: 'sidebar' },
    { title: '관리자 설정 열기', description: '관리자 설정에서 에이전트와 권한, 공간 배치와 공개 범위를 관리하세요. 설정 화면에서도 도움말을 열 수 있습니다.',
      anchor: '[data-guide="settings"]', view: 'sidebar' },
  ],
  admin: [
    { title: '에이전트 관리하기', description: '빈 현장에서는 기본 팀 만들기로 파트마다 5명을 배치하세요. 에이전트 메뉴에서 구성원의 파트, 권한과 외형을 설정할 수 있습니다.',
      anchor: '.settings-shell nav a[href$="/settings/agents"]' },
    { title: '현장 배치하기', description: '공간 꾸미기에서 파트와 생산 라인을 배치하세요. 레이아웃 만들기로 전체 구성을 미리 볼 수 있습니다. 업무 영역이나 FAB·라인을 선택하고 영역 이동을 끌면 가구·설비·표지가 함께 이동하며, FAB와 사무실이 맞닿는 면에는 에어샤워와 스피드게이트가 설치됩니다.',
      anchor: '.settings-shell nav a[href$="/settings/space"]' },
    { title: '공개 범위 정하기', description: '공개 범위에서 방문자가 질문과 조사 기록을 읽을 수 있는지 정하세요. 변경 저장을 누르면 적용됩니다.',
      anchor: '.settings-shell nav a[href$="/settings/privacy"]' },
  ],
}
