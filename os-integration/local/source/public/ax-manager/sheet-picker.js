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
                return report('목록에 있는 AX팀 관리장 시트를 선택하세요.');
              status.textContent = 'Google에서 이 계정의 시트 편집 권한을 확인하고 있습니다.';
              try {
                const url = new URL(location.href);
                url.searchParams.set('verify', '1');
                const response = await fetch(url, { redirect: 'error', cache: 'no-store' });
                if (!response.ok) return failed();
                const info = await response.json();
                report(
                  info.canEdit === true
                    ? '시트 반영 계정으로 지정했습니다. 업무 계정으로 돌아가세요.'
                    : '이 계정으로는 시트를 편집할 수 없습니다. 업무 계정 화면에서 이 Google 업무 계정을 다시 연결한 뒤 다시 선택하세요. 시트 편집 권한이 없으면 관리장 운영자에게 문의하세요.',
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
      report('‘AX팀 관리장 시트 선택’을 누르고 목록의 시트를 고르세요.');
      button.onclick = () => {
        button.disabled = true;
        tokenClient.requestAccessToken();
      };
    },
  });
})();
