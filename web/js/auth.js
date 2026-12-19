// 로그인·회원가입 화면 (다중 사용자 모드)

import { post } from './api.js';
import { brandMark, esc } from './ui.js';

export function showLogin(root, me, onSuccess) {
  let mode = 'login';
  const render = () => {
    const signup = mode === 'signup';
    root.innerHTML = `<div class="login"><form class="login-card" novalidate>
      <div class="login-top">
        <span class="login-mark">${brandMark()}</span>
        <h1>${signup ? 'Haru 계정 만들기' : 'Haru에 로그인'}</h1>
        <p>일정, 할 일, 루틴, 메모를 어느 기기에서나 이어서 봅니다.</p>
        <div class="group-list login-fields">
          <div class="group-row"><input class="row-input" name="username" placeholder="아이디" aria-label="아이디" autocomplete="username" required maxlength="32" autocapitalize="off" spellcheck="false"></div>
          <div class="group-row"><input class="row-input" type="password" name="password" placeholder="${signup ? '암호 (8자 이상)' : '암호'}" aria-label="암호"
            autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="8" maxlength="128"></div>
        </div>
        <p class="error-text" data-error hidden></p>
      </div>
      <div class="login-actions">
        <button class="btn btn-primary btn-lg" type="submit">${signup ? '계정 만들기' : '로그인'}</button>
        ${me.allow_signup ? `<button type="button" class="btn btn-ghost" data-mode="${signup ? 'login' : 'signup'}">${signup ? '이미 계정이 있습니다' : '계정 만들기'}</button>` : ''}
      </div>
    </form></div>`;
    root.querySelector('input[name=username]').focus();
  };
  render();
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) {
      mode = b.dataset.mode;
      render();
    }
  });
  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const err = root.querySelector('[data-error]');
    const username = f.elements.username.value.trim();
    const password = f.elements.password.value;
    if (!username || password.length < (mode === 'signup' ? 8 : 1)) {
      err.textContent = mode === 'signup' ? '아이디와 8자 이상의 비밀번호를 입력하세요.' : '아이디와 비밀번호를 입력하세요.';
      err.hidden = false;
      return;
    }
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await post(`/api/auth/${mode}`, { username, password }, { quiet: true });
      onSuccess();
    } catch (ex) {
      err.innerHTML = esc(ex.message);
      err.hidden = false;
      btn.disabled = false;
    }
  });
}
