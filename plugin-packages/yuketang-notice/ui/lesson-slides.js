import {sdk, esc, icon, sheet, toast, friendlyTime} from './shared.js';
import {sessionFetch} from './session-network.js';
import {lessonSlidesApi} from './lesson-slides-api.js';

export function openLessonSlides() {
  const startData = sdk.state.data;
  const sameSession = () => {
    const current = sdk.state.data;
    return current.loginState === 'logged_in' && current.sessionRevision === startData.sessionRevision &&
      current.account?.id === startData.account?.id && current.settings?.site === startData.settings?.site;
  };
  const fetcher = sessionFetch(sdk);
  let request, course, lesson, lessonPage = 0, lessonRows = [], moreLessons = false, exportId;
  let disposed = false;
  const api = () => lessonSlidesApi({site: startData.settings?.site, fetcher, signal: request.signal,
    csrf: () => sdk.request('web.cookie', {name: 'csrftoken'})});
  const row = (index, label, description) => `<button class="nav-row" data-choice="${index}">${icon('file')}<span class="row-copy"><span>${esc(label)}</span>${description ? `<small>${esc(description)}</small>` : ''}</span>${icon('next')}</button>`;
  const backButton = label => `<button class="nav-row" id="slides-back">${icon('back')}<span class="row-copy">${esc(label)}</span></button>`;
  const stopExport = () => {
    const id = exportId;
    exportId = undefined;
    if (id) sdk.request('media.cancelSlideExport', {exportId: id}).catch(() => {});
  };
  const dispose = () => {
    disposed = true;
    request?.abort();
    stopExport();
    window.removeEventListener('pagehide', dispose);
    window.removeEventListener('cursimple-visibility', onVisibility);
    window.removeEventListener('cursimple-export-progress', onProgress);
    unsubscribe?.();
  };
  const onVisibility = event => { if (!event.detail?.visible) closePage?.(); };
  const onProgress = event => {
    if (!exportId || event.detail?.id !== exportId) return;
    const status = document.getElementById('slides-export-status');
    if (status) status.textContent = `已处理 ${event.detail.completed} / ${status.dataset.total} 页`;
  };
  let closePage, unsubscribe;
  window.addEventListener('pagehide', dispose);
  window.addEventListener('cursimple-visibility', onVisibility);
  window.addEventListener('cursimple-export-progress', onProgress);
  unsubscribe = sdk.subscribe(() => { if (!sameSession()) closePage?.(); });

  function show(title, body, bind, back, label = '返回') {
    if (disposed) return;
    sheet(title, (back ? backButton(label) : '') + body, (root, close) => {
      closePage = close;
      if (back) root.querySelector('#slides-back').onclick = back;
      bind?.(root);
    }, {onClose: dispose});
  }

  async function load(title, get, render, retry, back, label, existing = null) {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const timeout = setTimeout(() => controller.abort('timeout'), 22000);
    if (!existing) show(title, '<p class="muted" role="status">正在读取…</p>', null, back, label);
    try {
      const result = await get(api());
      if (!disposed && request === controller && !controller.signal.aborted && sameSession()) render(result);
    } catch (error) {
      if (disposed || request !== controller || (controller.signal.aborted && controller.signal.reason !== 'timeout')) return;
      const message = controller.signal.aborted ? '读取超时，请重试' : error.message || '资料读取失败';
      if (existing) {
        existing.disabled = false;
        existing.textContent = '继续加载';
        toast(message, 'err');
      } else {
        show(title, `<p role="alert">${esc(message)}</p><button class="secondary" id="slides-retry">重试</button>`,
          root => { root.querySelector('#slides-retry').onclick = retry; }, back, label);
      }
    } finally { clearTimeout(timeout); }
  }

  function showCourses() {
    load('课后课件', service => service.courses(), courses => {
      show('课后课件', courses.length ? `<div class="group">${courses.map((item, i) => row(i, item.name, item.className === item.name ? '' : item.className)).join('')}</div>`
        : '<p class="muted">没有可查看的课程</p>', root => {
        root.querySelectorAll('[data-choice]').forEach(button => {
          button.onclick = () => {
            course = courses[Number(button.dataset.choice)];
            lessonRows = []; lessonPage = 0; moreLessons = false;
            fetchLessons();
          };
        });
      });
    }, showCourses);
  }

  function fetchLessons(existing = null) {
    load(course.name, service => service.lessons(course, lessonPage), result => {
      lessonRows = [...new Map([...lessonRows, ...result.lessons].map(item => [item.id, item])).values()];
      lessonPage++;
      moreLessons = result.more;
      showLessons();
    }, fetchLessons, showCourses, '返回课程', existing);
  }

  function showLessons() {
    request?.abort();
    const timeZone = sdk.state.context?.timeZone || 'Asia/Shanghai';
    show(course.name, (lessonRows.length ? `<div class="group">${lessonRows.map((item, i) => row(i, item.title,
      item.time ? friendlyTime(item.time, timeZone, Date.now()) : '')).join('')}</div>` : '<p class="muted">暂未找到课堂</p>') +
      (moreLessons ? '<button class="secondary" id="slides-more">继续加载</button>' : ''), root => {
      root.querySelectorAll('[data-choice]').forEach(button => {
        button.onclick = () => { lesson = lessonRows[Number(button.dataset.choice)]; showPresentations(); };
      });
      const more = root.querySelector('#slides-more');
      if (more) more.onclick = () => { more.disabled = true; more.textContent = '正在读取…'; fetchLessons(more); };
    }, showCourses, '返回课程');
  }

  function showPresentations() {
    load(lesson.title, service => service.presentations(course, lesson), presentations => {
      const supported = sdk.capabilities?.slideExport;
      const note = supported ? '' : '<p class="muted">更新课简后可导出 PDF 和图片 ZIP。</p>';
      const body = presentations.length ? presentations.map((item, index) => `
        <div class="att"><div class="att-head"><span class="type-tile">${icon('file')}</span><span class="row-copy"><span class="att-name">${esc(item.title)}</span></span></div>
        <div class="att-actions"><button class="secondary" data-pdf="${index}" ${supported ? '' : 'disabled'}>${icon('download')}PDF</button>
        <button class="secondary" data-zip="${index}" ${supported ? '' : 'disabled'}>${icon('download')}图片 ZIP</button></div></div>`).join('')
        : '<p class="muted">雨课堂暂未提供这节课的课件</p>';
      show(lesson.title, `${note}<div class="group">${body}</div>`, root => {
        root.querySelectorAll('[data-pdf], [data-zip]').forEach(button => {
          button.onclick = () => startExport(presentations[Number(button.dataset.pdf ?? button.dataset.zip)], 'pdf' in button.dataset ? 'pdf' : 'zip');
        });
      }, showLessons, '返回课堂');
    }, showPresentations, showLessons, '返回课堂');
  }

  function startExport(presentation, format) {
    const back = () => { stopExport(); showPresentations(); };
    load(presentation.title, service => service.pages(course, lesson, presentation), slides => {
      if (!slides.length || slides.some(page => !page.url) || slides.length > 200) {
        const message = !slides.length ? '这份课件暂时没有页面'
          : slides.length > 200 ? '这份课件超过 200 页，暂时无法导出' : '部分页面尚未开放，无法导出完整课件';
        show(presentation.title, `<p role="alert">${message}</p>`, null, back, '返回课件');
        return;
      }
      const id = `slides_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      exportId = id;
      show(presentation.title, `<p id="slides-export-status" data-total="${slides.length}" aria-live="polite">已处理 0 / ${slides.length} 页</p>
        <button class="secondary" id="slides-cancel">取消导出</button>`, root => {
        root.querySelector('#slides-cancel').onclick = back;
      }, back, '返回课件');
      sdk.request('media.exportSlides', {exportId: id, format, key: `${course.id}:${lesson.id}:${presentation.id}`,
        name: presentation.title, pages: slides.map(page => page.url)}).then(entry => {
        if (disposed || exportId !== id) return;
        exportId = undefined;
        const savedActions = `<div class="att-actions">${format === 'pdf' ? '<button class="secondary" id="slides-open">预览 PDF</button>' : ''}<button class="primary" id="slides-share">分享文件</button></div>`;
        show(presentation.title, `<p role="status">已下载到组件的下载记录</p>${savedActions}`, root => {
          for (const [button, command] of [['slides-open', 'media.openSaved'], ['slides-share', 'media.shareSaved']]) {
            const control = root.querySelector(`#${button}`);
            if (control) control.onclick = () => sdk.request(command, {id: entry.id}).catch(error => toast(error.message, 'err'));
          }
        }, back, '返回课件');
      }).catch(error => {
        if (disposed || exportId !== id) return;
        exportId = undefined;
        show(presentation.title, `<p role="alert">${esc(error.message || '下载失败')}</p><button class="secondary" id="slides-retry">重试</button>`,
          root => { root.querySelector('#slides-retry').onclick = () => startExport(presentation, format); }, back, '返回课件');
      });
    }, () => startExport(presentation, format), back, '返回课件');
  }

  showCourses();
}
