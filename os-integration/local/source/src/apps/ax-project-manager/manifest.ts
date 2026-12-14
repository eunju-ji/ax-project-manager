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
    '연결한 Google 시트와 GitHub 이슈에서 업무를 선택해 AX팀 프로젝트와 일정을 함께 관리합니다.',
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
      '개인별 업무 계정으로 자료를 조회하고 선택한 업무를 OS 작업공간 멤버에게 공유합니다.',
  },
  tags: ['프로젝트', '업무', '관리장'],
};
