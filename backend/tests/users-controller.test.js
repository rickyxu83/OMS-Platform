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

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    ended: false,
    status(value) {
      this.statusCode = value
      return this
    },
    json(value) {
      this.body = value
      return this
    },
    end() {
      this.ended = true
      return this
    },
  }
}

async function loadController({ queryHandler = null } = {}) {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = 'test-secret'
  clearBackendModuleCache()

  const calls = []
  async function query(sql, params = {}) {
    calls.push({ sql, params })
    if (queryHandler) {
      const handled = await queryHandler(sql, params)
      if (handled !== undefined) return handled
    }
    if (/FROM users WHERE id = :id/.test(sql)) {
      return [{
        id: 19,
        username: 'changrong@empty.local',
        real_name: '常勇',
        phone: null,
        email: 'changrong@empty.local',
        login_alias: 'chang.rong',
        role: 'driver',
        status: 'active',
        assistant_user_id: null,
      }]
    }
    return []
  }

  installMock(require.resolve('../src/config/db'), { query })
  installMock(require.resolve('../src/config/env'), {
    nodeEnv: 'test',
    jwtSecret: 'test-secret',
    isProduction: false,
    rootDir: process.cwd(),
    uploadDir: 'uploads',
  })

  return { controller: require('../src/modules/users/controller'), calls }
}

;(async () => {
  {
    // 改名同步考勤员工档案（2026-11-12 事故回归：司机改名后假勤与邮件仍显示旧名「常勇」）
    const { controller, calls } = await loadController()
    const req = {
      user: { id: 1, role: 'admin' },
      params: { id: '19' },
      body: { realName: '常荣' },
    }
    const res = createResponse()
    await controller.update(req, res)
    assert.equal(res.statusCode, 204)
    const profileSync = calls.find((call) => /UPDATE attendance_employee_profiles/.test(call.sql))
    assert.ok(profileSync, '改名应同步 attendance_employee_profiles')
    assert.equal(profileSync.params.employeeName, '常荣')
    assert.equal(Number(profileSync.params.userId), 19)
  }

  {
    // 不改名（realName 为空）时不触发档案同步
    const { controller, calls } = await loadController()
    const req = {
      user: { id: 1, role: 'admin' },
      params: { id: '19' },
      body: { phone: '13800000000', setPhone: true },
    }
    const res = createResponse()
    await controller.update(req, res)
    assert.equal(res.statusCode, 204)
    assert.equal(calls.some((call) => /UPDATE attendance_employee_profiles/.test(call.sql)), false)
  }

  {
    // 删除账号级联停用考勤档案（2026-11-12 事故回归：测试账号删除后考勤档案残留显示）
    const { controller, calls } = await loadController()
    const req = { user: { id: 1, role: 'admin' }, params: { id: '13' }, body: {} }
    const res = createResponse()
    await controller.remove(req, res)
    assert.equal(res.statusCode, 204)
    const cascade = calls.find((call) => /UPDATE attendance_employee_profiles/.test(call.sql) && /attendance_enabled/.test(call.sql))
    assert.ok(cascade, '删除账号应级联停用考勤档案')
    assert.equal(cascade.params.enabled, 0)
    assert.equal(Number(cascade.params.userId), 13)
  }

  {
    // 管理员重置密码后解除登录限流（2026-12-23 生产事故回归：c506a349 调用 clearLoginRateLimitForUser 但函数从未定义，
    // PUT /users/:id 改密必抛 ReferenceError 500——且 500 在 UPDATE 提交之后，密码实际已改成功）
    const { controller, calls } = await loadController()
    const req = {
      user: { id: 1, role: 'admin' },
      params: { id: '19' },
      body: { password: 'NewPass#2026x' },
    }
    const res = createResponse()
    await controller.update(req, res)
    assert.equal(res.statusCode, 204)
    assert.ok(calls.some((call) => /password_hash/.test(call.sql)), '改密应更新 password_hash')
    assert.ok(
      calls.some((call) => /FROM audit_logs/.test(call.sql) && /login_failed/.test(call.sql)),
      '改密后应回查近期失败登录来源 IP 解除限流',
    )
  }

  console.log('users-controller tests passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
