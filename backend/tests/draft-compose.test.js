const assert = require('node:assert/strict')

function clearBackendModuleCache() {
  const backendRoot = `${process.cwd()}/src/`
  for (const id of Object.keys(require.cache)) {
    if (id.startsWith(backendRoot)) delete require.cache[id]
  }
}

function installMock(modulePath, exports) {
  require.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
  }
}

function loadComposer({ dbHandler }) {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = 'test-secret'
  process.env.ADMIN_BASE_PATH = '/admin'
  clearBackendModuleCache()

  const executed = []
  const fakeConnection = {
    execute: async (sql, params = {}) => {
      executed.push({ sql, params })
      const rows = await dbHandler(sql, params)
      return [rows, []]
    },
  }
  installMock(require.resolve('../src/config/db'), {
    query: async (sql, params = {}) => {
      executed.push({ sql, params })
      return dbHandler(sql, params)
    },
    transaction: async (work) => work(fakeConnection),
  })

  return {
    composer: require('../src/modules/service-orders/draft-compose'),
    pinyinSearch: require('../src/utils/pinyin-search'),
    executed,
  }
}

function mockRes() {
  const state = { body: null }
  return {
    state,
    json(payload) {
      state.body = payload
      return this
    },
  }
}

;(async () => {
  // 1. 拼音兜底匹配：语音识别「晶圆」应命中「精元电脑」，但不误伤无关公司或单字
  {
    const { pinyinSearch } = loadComposer({ dbHandler: async () => [] })
    const jingyuanJiangsu = { name: '精元电脑(江苏)有限公司', map_poi_name: '', contact_name: '' }
    const jingyuanChangshu = { name: '常熟精元电脑有限公司', map_poi_name: '', contact_name: '' }
    const unrelated = { name: '苏州宏达电子有限公司', map_poi_name: '', contact_name: '' }

    assert.equal(pinyinSearch.customerMatchesTextKeyword(jingyuanJiangsu, '晶圆'), false)
    assert.equal(pinyinSearch.customerMatchesPinyinKeyword(jingyuanJiangsu, '晶圆'), true)
    assert.equal(pinyinSearch.customerMatchesPinyinKeyword(jingyuanChangshu, '晶圆'), true)
    assert.equal(pinyinSearch.customerMatchesPinyinKeyword(unrelated, '晶圆'), false)
    // 单字不触发拼音兜底，防止大面积误命中
    assert.equal(pinyinSearch.customerMatchesPinyinKeyword(jingyuanJiangsu, '晶'), false)
  }

  // 2. 纯函数校验：时间归一化与先后顺序、服务模块白名单、默认类型与月报类别
  {
    const { composer } = loadComposer({ dbHandler: async () => [] })
    assert.equal(composer.normalizeDateTimeInput('2026-11-30 09:00', '出发时间'), '2026-11-30T09:00')
    assert.equal(composer.normalizeDateTimeInput('2026-11-30T10:30:00', '到达时间'), '2026-11-30T10:30')
    assert.throws(() => composer.normalizeDateTimeInput('明天早上9点', '出发时间'), /格式不正确/)

    assert.doesNotThrow(() => composer.validateChronology({
      departureAt: '2026-11-30T09:00',
      actualStartAt: '2026-11-30T10:00',
      actualEndAt: '2026-11-30T12:00',
      returnAt: '2026-11-30T13:00',
    }))
    assert.throws(() => composer.validateChronology({
      departureAt: '2026-11-30T10:00',
      actualStartAt: '2026-11-30T09:30',
    }), /不能早于/)

    assert.deepEqual(composer.normalizeModulesInput('onsite', ['inspect', 'replacement']), ['inspect', 'replacement'])
    assert.throws(() => composer.normalizeModulesInput('onsite', ['inspection']), /不支持服务事项/)
    assert.throws(() => composer.normalizeModulesInput('remote', ['inspect']), /不支持服务事项/)
    assert.equal(composer.deriveServiceType('onsite', ['inspect']), 'inspect')
    assert.equal(composer.deriveServiceType('onsite', ['replacement']), 'repair')
    assert.equal(composer.deriveTimesheetCategory('remote', ['repair']), '排障')
    assert.equal(composer.deriveTimesheetCategory('office', ['office_materials']), '方案与资料')
  }

  // 3. 端到端合成：语音同音词「晶圆」→ 返回 needs_confirmation + 按本人频次排序的候选，不写脏草稿
  {
    const customers = [
      {
        id: 5,
        name: '精元电脑(江苏)有限公司',
        name_key: '精元电脑(江苏)有限公司',
        code: 'C005',
        address: '苏州市吴江区汾湖国道路508号',
        contact_name: '黄政',
        contact_phone: '18962583278',
        service_order_count: 18,
        engineer_order_count: 12,
        engineer_last_used_at: '2026-11-10 15:00:00',
      },
      {
        id: 42,
        name: '常熟精元电脑有限公司',
        name_key: '常熟精元电脑有限公司',
        code: 'C042',
        address: '常熟高新区朝阳路7号',
        contact_name: '鲁诗意',
        contact_phone: '0512-52922228',
        service_order_count: 2,
        engineer_order_count: 0,
        engineer_last_used_at: null,
      },
    ]
    const savedDrafts = new Map()
    const { composer, executed } = loadComposer({
      dbHandler: async (sql, params) => {
        if (/CREATE TABLE IF NOT EXISTS self_report_drafts/.test(sql)) return []
        if (/FROM customers c\s+LEFT JOIN/.test(sql)) return customers
        if (/FROM customers c\s+WHERE c\.id = :customerId/.test(sql)) {
          return customers.filter((c) => c.id === Number(params.customerId))
        }
        if (/FROM customer_contacts cc/.test(sql)) {
          return [{ id: 10, name: '黄政', phone: '18962583278', use_count: 8, engineer_use_count: 6, engineer_last_used_at: '2026-11-10 15:00:00' }]
        }
        if (/FROM devices\s+WHERE customer_id/.test(sql)) {
          return [{ id: 88, name: '核心交换机', model: 'H3C S6850', pn: 'PN-1', serial_no: 'SN-88', location: '机房', remark: '' }]
        }
        if (/FROM service_reports sr/.test(sql)) {
          return [{ file_id: 999, signer_name: '黄政' }]
        }
        if (/INSERT INTO self_report_drafts/.test(sql)) {
          savedDrafts.set(params.draftKey, {
            id: 501,
            engineer_id: params.engineerId,
            draft_scope: 'create',
            service_order_id: 0,
            draft_key: params.draftKey,
            payload_json: params.payloadJson,
            client_updated_at: params.clientUpdatedAt,
            created_at: '2026-11-30 23:20:00',
            updated_at: '2026-11-30 23:20:00',
          })
          return { insertId: 501 }
        }
        if (/FROM self_report_drafts/.test(sql)) {
          const hit = savedDrafts.get(params.draftKey)
          return hit ? [hit] : []
        }
        return []
      },
    })

    // 3a. 传语音同音词「晶圆」→ 先确认，不落库
    const res1 = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          customerKeyword: '晶圆',
          serviceMode: 'onsite',
          serviceModules: ['inspect'],
          issueDescription: '例行现场巡检',
          workContent: '现场巡检设备运行正常。',
          departureAt: '2026-11-30 09:00',
          actualStartAt: '2026-11-30 10:00',
          actualEndAt: '2026-11-30 12:00',
          returnAt: '2026-11-30 13:00',
        },
      },
      res1,
    )
    assert.equal(res1.state.body.status, 'needs_confirmation')
    assert.equal(res1.state.body.reason, 'customer_pinyin_confirm')
    assert.equal(res1.state.body.candidates.length, 2)
    assert.equal(res1.state.body.candidates[0].id, 5)
    assert.equal(savedDrafts.size, 0)

    // 3b. 确认 customerId=5 后合成草稿：自动补地址/联系人/可复用签名，生成直达链接，readyForSubmit=true
    const res2 = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          customerId: 5,
          serviceMode: 'onsite',
          serviceModules: ['inspect'],
          issueDescription: '精元例行现场巡检',
          workContent: '现场巡检机房设备运行状态良好，无告警异常。',
          departureAt: '2026-11-30 09:00',
          actualStartAt: '2026-11-30 10:00',
          actualEndAt: '2026-11-30 12:00',
          returnAt: '2026-11-30 13:00',
          result: 'resolved',
        },
      },
      res2,
    )
    const out2 = res2.state.body
    assert.equal(out2.status, 'saved')
    assert.equal(out2.readyForSubmit, true)
    assert.deepEqual(out2.missingFields, [])
    assert.equal(out2.item.payload.customerId, '5')
    assert.equal(out2.item.payload.contactName, '黄政')
    assert.equal(out2.item.payload.customerSignatureFileId, '999')
    assert.equal(out2.reusedCustomerSignature.matched, true)
    assert.match(out2.draftUrl, /^https:\/\/oms\.example\.test\/admin\/service-report\/new\?mode=onsite&draft=1&draftKey=/)
    assert.equal(out2.customerDevices.length, 1)
    // 纯巡检模块不应发出「目标设备可关联」的误导提醒
    assert.equal(out2.warnings.some((w) => /已登记设备/.test(w)), false)

    // 3d. 备件更换模块：未填备件 → missingFields 提示缺 parts；填了硬盘+PN 但未绑设备 → 提示缺 parts[].deviceId；补上 deviceId → readyForSubmit=true
    const resPartMissing = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          customerId: 5,
          serviceMode: 'onsite',
          serviceModules: ['replacement'],
          issueDescription: '更换故障硬盘（PN 270-301）',
          workContent: '现场更换故障硬盘。',
          departureAt: '2026-11-30 09:00',
          actualStartAt: '2026-11-30 10:00',
          actualEndAt: '2026-11-30 11:30',
          returnAt: '2026-11-30 12:30',
          result: 'resolved',
          parts: [{ actionType: 'replacement', partName: '硬盘', partNo: '270-301', quantity: 1, unit: '块' }],
        },
      },
      resPartMissing,
    )
    assert.equal(resPartMissing.state.body.readyForSubmit, false)
    assert.ok(resPartMissing.state.body.missingFields.some((f) => f.field === 'parts[].deviceId'))

    const resPartOk = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          draftKey: resPartMissing.state.body.draftKey,
          parts: [{ actionType: 'replacement', partName: '硬盘', partNo: '270-301', quantity: 1, unit: '块', deviceId: 88 }],
        },
      },
      resPartOk,
    )
    assert.equal(resPartOk.state.body.readyForSubmit, true)
    assert.deepEqual(resPartOk.state.body.missingFields, [])
    assert.equal(resPartOk.state.body.item.payload.parts[0].partNo, '270-301')
    assert.equal(resPartOk.state.body.item.payload.parts[0].deviceId, '88')

    // 3e. 现场安装模块：installDevices + installation 硬件部件
    const resInstall = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          customerId: 5,
          serviceMode: 'onsite',
          serviceModules: ['install'],
          issueDescription: '新购服务器安装与内存扩容',
          workContent: '完成新服务器上架并安装 2 根 64G 内存。',
          departureAt: '2026-12-01 09:00',
          actualStartAt: '2026-12-01 10:00',
          actualEndAt: '2026-12-01 14:00',
          returnAt: '2026-12-01 15:00',
          result: 'resolved',
          installDevices: [{ id: 'inst-1', inputMode: 'manual', model: 'HPE DL380 Gen11', pn: 'P52534-AA1', serialNo: 'SN001' }],
          parts: [{ actionType: 'installation', installDeviceDraftId: 'inst-1', partName: '64G 内存', partNo: 'P43331-B21', quantity: 2, unit: '根' }],
        },
      },
      resInstall,
    )
    assert.equal(resInstall.state.body.readyForSubmit, true)
    assert.deepEqual(resInstall.state.body.missingFields, [])
    assert.equal(resInstall.state.body.item.payload.installDevices[0].model, 'HPE DL380 Gen11')
    assert.equal(resInstall.state.body.item.payload.parts[0].installDeviceDraftId, 'inst-1')

    // 3f. 远程换件模块：timesheetCategory 自动推导为「协调」，无需签名
    const resRemote = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          customerId: 5,
          serviceMode: 'remote',
          serviceModules: ['replacement'],
          issueDescription: '远程协助更换故障硬盘',
          workContent: '远程指导客户更换槽位 0 硬盘。',
          actualStartAt: '2026-12-01 14:00',
          actualEndAt: '2026-12-01 15:00',
          result: 'resolved',
          parts: [{ actionType: 'replacement', partName: '硬盘', partNo: '270-301', quantity: 1, unit: '块', deviceId: 88 }],
        },
      },
      resRemote,
    )
    assert.equal(resRemote.state.body.readyForSubmit, true)
    assert.equal(resRemote.state.body.item.payload.timesheetCategory, '协调')

    // 3g. 内勤方案模块：可选绑定客户、无 result/签名要求
    const resOffice = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          serviceMode: 'office',
          serviceModules: ['office_materials'],
          customerId: 5,
          issueDescription: '编写客户扩容方案',
          workContent: '完成方案文档输出。',
          actualStartAt: '2026-12-01 15:00',
          actualEndAt: '2026-12-01 17:00',
        },
      },
      resOffice,
    )
    assert.equal(resOffice.state.body.readyForSubmit, true)
    assert.equal(resOffice.state.body.item.payload.timesheetCategory, '方案与资料')
    assert.equal(resOffice.state.body.item.payload.customerId, '5')

    // 3c. 按 draftKey 增量补齐设备与返程时间，保留原有标题与工作内容
    const res3 = mockRes()
    await composer.composeSelfReportDraft(
      {
        user: { id: 4, role: 'engineer' },
        protocol: 'https',
        get: () => 'oms.example.test',
        body: {
          draftKey: out2.draftKey,
          targetDeviceIds: [88],
          returnAt: '2026-11-30 13:15',
        },
      },
      res3,
    )
    const out3 = res3.state.body
    assert.equal(out3.status, 'saved')
    assert.equal(out3.draftKey, out2.draftKey)
    assert.equal(out3.item.payload.issueDescription, '精元例行现场巡检')
    assert.equal(out3.item.payload.returnAt, '2026-11-30T13:15')
    assert.deepEqual(out3.item.payload.targetDeviceIds, ['88'])
    assert.equal(out3.item.payload.targetDevices[0].serialNo, 'SN-88')
    assert.ok(executed.some((c) => /INSERT INTO self_report_drafts/.test(c.sql)))
  }

  console.log('draft-compose.test.js OK')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
