const sites = new Set(['changjiang.yuketang.cn', 'www.yuketang.cn', 'huanghe.yuketang.cn', 'pro.yuketang.cn']);
const numericId = value => typeof value === 'string' && /^[1-9]\d{0,29}$/.test(value)
  ? value : Number.isSafeInteger(value) && value > 0 ? String(value) : '';
const presentationId = value => typeof value === 'string' && /^[\w-]{1,96}$/.test(value) ? value : numericId(value);

export function lessonSlidesApi({site, fetcher, csrf, signal}) {
  const base = `https://${sites.has(site) ? site : 'changjiang.yuketang.cn'}`;
  async function read(path, classroom) {
    const headers = {Accept: 'application/json'};
    if (classroom) {
      const university = String(classroom.universityId);
      Object.assign(headers, {xtbz: 'ykt', 'Xt-Agent': 'web', 'X-Client': 'web',
        'uv-id': university, 'university-id': university, 'classroom-id': classroom.id, 'X-CSRFToken': await csrf()});
    }
    const response = await fetcher(base + path, {credentials: 'include', headers, signal});
    if (response.status === 401) throw new Error('登录已失效，请重新登录雨课堂');
    if (response.status === 403) throw new Error('雨课堂未开放这份资料的访问权限');
    if (!response.ok) throw new Error(`雨课堂请求失败（HTTP ${response.status}）`);
    const text = await response.text();
    let json;
    try {
      // Classroom IDs can be 64-bit snowflakes. Retain their exact decimal digits.
      json = JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token =>
        /^\d{16,}$/.test(token) && !Number.isSafeInteger(Number(token)) ? `"${token}"` : token));
    } catch { throw new Error('雨课堂返回的资料格式异常，请重试'); }
    if (String(json?.code) === '50000' || json?.msg === 'UNAUTHENTICATED') throw new Error('登录已失效，请重新登录雨课堂');
    if (String(json?.code) === '50030' || json?.msg === 'LESSON_ON') throw new Error('课堂还在进行，请下课后再查看课件');
    if (json?.success === false || [json?.code, json?.errcode].some(code => code != null && String(code) !== '0')) {
      throw new Error('雨课堂暂未开放这份资料，请稍后重试');
    }
    if (!json?.data || typeof json.data !== 'object') throw new Error('雨课堂返回的资料格式异常，请重试');
    return json.data;
  }

  return {
    async courses() {
      const data = await read('/v2/api/web/courses/list?identity=2');
      if (!Array.isArray(data.list)) throw new Error('课程列表读取失败，请重试');
      const school = data.list.find(row => row?.course?.university_id || row?.university_id);
      const fallback = school?.course?.university_id || school?.university_id || 0;
      return data.list.flatMap(row => {
        const id = numericId(row?.classroom_id);
        return id ? [{id, name: String(row.course?.name || row.name || '课程'), className: String(row.name || ''),
          universityId: Number(row.course?.university_id || row.university_id || fallback) || 0}] : [];
      });
    },
    async lessons(course, page = 0) {
      const id = numericId(course.id);
      if (!id) throw new Error('课程编号无效');
      const size = 50;
      const data = await read(`/v2/api/web/logs/learn/${id}?actype=-1&page=${page}&offset=${size}&sort=-1`);
      if (!Array.isArray(data.activities)) throw new Error('课堂列表读取失败，请重试');
      const lessons = data.activities.flatMap(row => {
        const lessonId = numericId(row?.courseware_id) || numericId(row?.id);
        if (String(row?.type) !== '14' || !lessonId) return [];
        const stamp = Number(row.start || row.create_time);
        const time = Number.isFinite(stamp) && stamp > 0 ? (stamp < 1e12 ? stamp * 1000 : stamp) : 0;
        return [{id: lessonId, title: String(row.title || '课堂'), time}];
      });
      return {lessons: [...new Map(lessons.map(lesson => [lesson.id, lesson])).values()], more: data.activities.length >= size};
    },
    async presentations(course, lesson) {
      const data = await read(`/api/v3/classroom-report/student/lesson-info?lesson_id=${lesson.id}`, course);
      let ids = Array.isArray(data.presentationIds) ? data.presentationIds : [];
      if (!ids.length) {
        const review = await read(`/api/v3/classroom-report/student/review?lesson_id=${lesson.id}`, course);
        const entries = review.lessonStats?.presentation;
        if (Array.isArray(entries)) ids = entries.map(item => item?.presentationId ?? item?.id);
      }
      const name = String(data.lessonName || data.title || lesson.title);
      return [...new Set(ids.map(presentationId).filter(Boolean))].map((id, index, all) =>
        ({id, title: all.length > 1 ? `${name} · 课件 ${index + 1}` : name}));
    },
    async pages(course, lesson, presentation) {
      const data = await read(`/api/v3/classroom-report/student/ppt?lesson_id=${lesson.id}&presentationId=${encodeURIComponent(presentation.id)}`, course);
      const list = Array.isArray(data) ? data : data.slideList;
      if (!Array.isArray(list)) throw new Error('课件页面读取失败，请重试');
      return list.map((slide, index) => {
        const cover = slide?.cover || slide?.coverUrl || slide?.thumbnail;
        const raw = typeof cover === 'string' ? cover.trim() : '';
        let url = '';
        try {
          const parsed = new URL(raw);
          if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash) url = raw;
        } catch { /* An unpublished page cannot be downloaded. */ }
        const number = Number(slide?.index);
        return {url, number: Number.isSafeInteger(number) && number > 0 ? number : index + 1};
      }).sort((a, b) => a.number - b.number);
    },
  };
}
