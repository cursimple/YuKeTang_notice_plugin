import test from 'node:test';
import assert from 'node:assert/strict';
import {lessonSlidesApi, formatTerm, sortCourses, filterCourses, courseColorIndex} from '../plugin-packages/yuketang-notice/ui/lesson-slides-api.js';

const site = 'changjiang.yuketang.cn';
const cover = 'https://changjiang-private-qn.yuketang.cn/slide/sample.jpg?e=1&token=example';

test('全部课程合并在读与已归档，去重并按当前学期优先排序', async () => {
  const requests = [];
  const service = lessonSlidesApi({site, csrf: () => 'fixture', fetcher: async url => {
    const parsed = new URL(url);
    requests.push(parsed.pathname);
    if (parsed.pathname === '/v2/api/web/courses/list') {
      return new Response(JSON.stringify({data: {list: [
        {classroom_id: 102, course: {name: '高等数学', university_id: 2797}, name: '一班', teacher: {name: '王老师', avatar: 'https://thirdwx.qlogo.cn/mmopen/example/132'}, term: 202501, create_time: 100},
        {classroom_id: 101, course: {name: '计算机网络', university_id: 2797, university_mini_logo: '//qn-sx.yuketang.cn/logo.png'}, name: '网络一班', teacher: {name: '张老师', avatar: 'http://sfe.ykt.io/t1.jpg'}, term: 202502, top_time: 50, create_time: 90, students_count: 68},
      ]}}));
    }
    if (parsed.pathname === '/v/course_meta/my_archive_courses') {
      return new Response(JSON.stringify({data: {classrooms: [
        {id: 101, course: {name: '计算机网络重复'}, name: '重复项', teacher: {name: '张老师'}},
        {id: 201, course: {name: '离散数学', university_mini_logo: 'https://qn-sx.yuketang.cn/logo2.png'}, name: '计科班', teacher: {name: '赵老师', picture: 'http://sfe.ykt.io/t2.jpg'}, create_time: '2025-12-08 12:18:24', students_count: 64},
      ]}}));
    }
    return new Response('{}', {status: 404});
  }});

  const courses = await service.courses();
  assert.deepEqual(courses.map(c => ({id: c.id, name: c.name, archived: c.archived, isCurrentTerm: c.isCurrentTerm, universityId: c.universityId})), [
    {id: '101', name: '计算机网络', archived: false, isCurrentTerm: true, universityId: 2797},
    {id: '102', name: '高等数学', archived: false, isCurrentTerm: false, universityId: 2797},
    {id: '201', name: '离散数学', archived: true, isCurrentTerm: false, universityId: 2797},
  ]);
  assert.equal(courses[0].teacherAvatar, 'https://sfe.ykt.io/t1.jpg');
  assert.equal(courses[0].universityLogo, 'https://qn-sx.yuketang.cn/logo.png');
  assert.equal(courses[0].studentsCount, 68);
  assert.equal(courses[1].teacherAvatar, 'https://thirdwx.qlogo.cn/mmopen/example/132');
  assert.equal(courses[2].teacherAvatar, 'https://sfe.ykt.io/t2.jpg');
  assert.equal(courses[2].universityLogo, 'https://qn-sx.yuketang.cn/logo2.png');
  assert.equal(courses[2].studentsCount, 64);
  assert.equal(courseColorIndex('101'), courseColorIndex('101'));
  assert.ok(courseColorIndex('101') >= 0 && courseColorIndex('101') < 8);
  assert.ok(requests.includes('/v2/api/web/courses/list'));
  assert.ok(requests.includes('/v/course_meta/my_archive_courses'));
});

test('v2 课程列表失败时回退到 learning_list，归档接口失败不影响在读课程', async () => {
  const service = lessonSlidesApi({site, csrf: () => 'fixture', fetcher: async url => {
    const pathname = new URL(url).pathname;
    if (pathname === '/v2/api/web/courses/list') return new Response('', {status: 500});
    if (pathname === '/v/course_meta/learning_list/') {
      return new Response(JSON.stringify({data: [
        {classroom_id: 301, course_name: '编译原理', classroom_name: '软件班', teacher: {name: '陈老师'}},
      ]}));
    }
    if (pathname === '/v/course_meta/my_archive_courses') return new Response('', {status: 500});
    return new Response('{}', {status: 404});
  }});
  const courses = await service.courses();
  assert.equal(courses.length, 1);
  assert.equal(courses[0].id, '301');
  assert.equal(courses[0].name, '编译原理');
  assert.equal(courses[0].teacher, '陈老师');
});

test('空列表回退兼容带 list 的结果，归档课程沿用班级字段', async () => {
  const service = lessonSlidesApi({site, fetcher: async url => {
    const row = {classroom_id: 111, course_name: '操作系统', classroom_name: '一班'};
    const data = url.includes('learning_list') ? {list: [row]} :
      url.includes('archive') ? {classrooms: [{...row, id: 222, classroom_name: '二班'}]} : {list: []};
    return new Response(JSON.stringify({data}));
  }});
  assert.deepEqual((await service.courses()).map(course => [course.id, course.name, course.className]),
    [['111', '操作系统', '一班'], ['222', '操作系统', '二班']]);
});

test('学期格式化与课程搜索、在读/归档筛选', () => {
  assert.equal(formatTerm(202501), '2025秋');
  assert.equal(formatTerm(202502), '2026春');
  assert.equal(formatTerm(0), '');

  const list = sortCourses([
    {id: '2', name: '离散数学', className: '计科班', teacher: '赵老师', term: 0, archived: true, topTime: 0, createTime: 1},
    {id: '1', name: '计算机网络', className: '网络一班', teacher: '张老师', term: 202502, archived: false, topTime: 0, createTime: 2},
  ]);
  assert.equal(filterCourses(list, {scope: 'all'}).length, 2);
  assert.deepEqual(filterCourses(list, {scope: 'current'}).map(c => c.id), ['1']);
  assert.deepEqual(filterCourses(list, {scope: 'archived'}).map(c => c.id), ['2']);
  assert.deepEqual(filterCourses(list, {query: '赵老师'}).map(c => c.id), ['2']);
  assert.deepEqual(filterCourses(list, {query: '2026春'}).map(c => c.id), ['1']);
});

test('课后课件保留课堂雪花 ID，同时提取自学课件，查询多个课件并按页码排序', async () => {
  const requests = [];
  const service = lessonSlidesApi({site, csrf: () => 'fixture', fetcher: async (url, init) => {
    const parsed = new URL(url);
    requests.push({url: parsed, init});
    if (parsed.pathname === '/v2/api/web/courses/list') {
      return new Response('{"data":{"list":[{"classroom_id":101,"course":{"name":"高等数学","university_id":2797}}]}}');
    }
    if (parsed.pathname === '/v/course_meta/my_archive_courses') {
      return new Response('{"data":{"classrooms":[]}}');
    }
    if (parsed.pathname === '/v2/api/web/logs/learn/101') {
      return new Response('{"data":{"activities":[{"type":14,"courseware_id":924887654321234567,"title":"绪论","is_finished":true},{"type":2,"courseware_id":9,"title":"预习课件"}]}}');
    }
    if (parsed.pathname === '/api/v3/classroom-report/student/lesson-info') {
      return new Response('{"code":0,"data":{"presentationIds":["first","second"],"lessonName":"绪论"}}');
    }
    if (parsed.pathname === '/api/v3/classroom-report/student/ppt') {
      return new Response(JSON.stringify({data: [{index: '2', coverUrl: cover}, {index: '1', cover: cover + '1'}]}));
    }
    if (parsed.pathname === '/v2/api/web/cards/detlist/9') {
      return new Response(JSON.stringify({errcode: 0, data: {Title: '预习课件', Slides: [
        {PageIndex: 2, Cover: '//yangtse-oplat.xuetangx.com/weboffice/images/p2.jpg'},
        {PageIndex: 1, Cover: 'https://yangtse-oplat.xuetangx.com/weboffice/images/p1.jpg'},
      ]}}));
    }
    return new Response('{}', {status: 404});
  }});

  const [course] = await service.courses();
  const {lessons, cards, items, more} = await service.lessons(course);
  assert.equal(more, false);
  assert.deepEqual(lessons.map(item => item.id), ['924887654321234567']);
  assert.deepEqual(cards.map(item => item.id), ['9']);
  assert.deepEqual(items.map(item => `${item.kind}:${item.id}`), ['lesson:924887654321234567', 'cards:9']);

  const presentations = await service.presentations(course, lessons[0]);
  assert.deepEqual(presentations.map(item => item.title), ['绪论 课件 1', '绪论 课件 2']);
  const pages = await service.pages(course, lessons[0], presentations[1]);
  assert.deepEqual(pages, [{number: 1, url: cover + '1'}, {number: 2, url: cover}]);

  const cardPages = await service.cardPages(course, cards[0]);
  assert.deepEqual(cardPages, [
    {number: 1, url: 'https://yangtse-oplat.xuetangx.com/weboffice/images/p1.jpg'},
    {number: 2, url: 'https://yangtse-oplat.xuetangx.com/weboffice/images/p2.jpg'},
  ]);

  const pptRequest = requests.find(r => r.url.pathname === '/api/v3/classroom-report/student/ppt');
  assert.equal(pptRequest.url.searchParams.get('lesson_id'), '924887654321234567');
  assert.equal(pptRequest.url.searchParams.get('presentationId'), 'second');
  assert.equal(pptRequest.init.headers['university-id'], '2797');
  assert.equal(pptRequest.init.headers['X-CSRFToken'], 'fixture');
});

test('区分平台拒绝访问、登录过期和未下课', async () => {
  const course = {id: '101', universityId: 2797};
  const lesson = {id: '99', title: '课'};
  for (const [response, error] of [
    [new Response('', {status: 403}), /访问权限/],
    [new Response('{"code":"50000"}'), /重新登录/],
    [new Response('{"code":50030}'), /还在进行/],
  ]) {
    const service = lessonSlidesApi({site, csrf: () => '', fetcher: async () => response});
    await assert.rejects(service.presentations(course, lesson), error);
  }
});
