import { APP_ICON_URLS } from '@/core/registry/appIcons';
import type { AppManifest } from '@/types/app';

export const projectManagerManifest: AppManifest = {
  id: 'ax-project-manager',
  componentKey: 'AxProjectManagerApp',
  type: 'shortcut',
  entryUrl: '/ax-manager',
  surface: 'system',
  placement: { desktopDefault: true },
  name: 'AX팀 프로젝트 관리장',
  description:
    '연결한 업무 계정의 자료에서 프로젝트·태스크·작업 내역을 모아 AX팀 주간보고 자료를 만듭니다.',
  category: 'Productivity',
  icon: 'Kanban',
  iconUrl: APP_ICON_URLS['ax-project-manager'],
  iconStyle: 'tile-gradient',
  iconGradient: 'blue',
  ownerName: 'AX팀',
  ownerTeam: 'AX팀',
  status: 'active',
  version: '0.1.0',
  permissions: ['user', 'admin'],
  display: {
    defaultWidth: 1180,
    defaultHeight: 790,
    minWidth: 360,
    minHeight: 420,
    resizable: true,
    dockable: true,
  },
  dataAccess: {
    userProfile: true,
    sensitiveData: true,
    externalApi: true,
    fileUpload: false,
    description:
      '팀원이 연결한 업무 계정의 자료를 읽어 판별 결과(제목, 160자 이하 요약, 날짜)만 OS 작업공간 멤버와 공유합니다.',
  },
  tags: ['프로젝트', '업무', '관리장'],
};
