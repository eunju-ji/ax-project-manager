// The Picker token stays in this page and requests only file-level access.
(() => {
  const { file, scope, account, client, app, key } = document.querySelector('main').dataset;
  const button = document.getElementById('choose');
  const status = document.getElementById('status');
  function report(message) {
    status.textContent = message;
    button.disabled = false;
  }
  function failed() {
    report('Google 파일 선택기를 열지 못했습니다. 로그인 계정과 파일 선택기 설정을 확인하세요.');
  }
  function loadFailed() {
    report('Google 파일 선택기를 불러오지 못했습니다. 다시 불러오세요.');
    button.textContent = '파일 선택기 다시 불러오기';
    button.onclick = () => location.reload();
  }
  if (!window.gapi || !window.google?.accounts?.oauth2) {
    return loadFailed();
  }
  gapi.load('picker', {
    onerror: loadFailed,
    timeout: 15000,
    ontimeout: loadFailed,
    callback() {
      const tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: client,
        scope,
        login_hint: account,
        include_granted_scopes: false,
        error_callback: failed,
        callback(result) {
          if (result.error || !result.access_token || result.scope?.trim() !== scope)
            return failed();
          const picker = google.picker;
          const view = new picker.DocsView(picker.ViewId.SPREADSHEETS)
            .setFileIds(file)
            .setMode(picker.DocsViewMode.LIST);
          new picker.PickerBuilder()
            .setAppId(app)
            .setDeveloperKey(key)
            .setOAuthToken(result.access_token)
            .setOrigin(location.origin)
            .enableFeature(picker.Feature.NAV_HIDDEN)
            .addView(view)
            .setCallback(async (selection) => {
              if (selection.action === picker.Action.CANCEL)
                return report('파일 선택을 취소했습니다.');
              if (selection.action !== picker.Action.PICKED) return;
              if (selection.docs?.length !== 1 || selection.docs[0].id !== file)
                return report('지정된 AX팀 프로젝트 관리장을 선택하세요.');
              status.textContent = 'Google에서 이 계정의 관리장 편집 권한을 확인하고 있습니다.';
              try {
                const url = new URL(location.href);
                url.searchParams.set('verify', '1');
                const response = await fetch(url, { redirect: 'error', cache: 'no-store' });
                if (!response.ok) return failed();
                const info = await response.json();
                report(
                  info.canEdit === true
                    ? '관리장 파일 편집 권한을 확인했습니다. 업무 계정으로 돌아가세요.'
                    : '연결된 계정으로 다시 선택하세요. 이전 연결이면 Google 계정을 다시 연결하고, 원본의 편집 권한을 확인하세요.',
                );
                if (info.canEdit === true) button.disabled = true;
              } catch {
                failed();
              }
            })
            .build()
            .setVisible(true);
        },
      });
      report('연결한 Google 계정으로 관리장 원본을 선택하세요.');
      button.onclick = () => {
        button.disabled = true;
        tokenClient.requestAccessToken();
      };
    },
  });
})();
