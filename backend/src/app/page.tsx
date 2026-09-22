const routes = [
  ["POST", "/api/user/login", "邮箱+密码+altcha 登录"],
  ["POST", "/api/user/logout", "登出"],
  ["GET", "/api/user/info", "当前登录用户信息"],
  ["POST", "/api/user/reset", "发送重置密码验证码"],
  ["POST", "/api/user/reset/confirm", "确认重置密码"],
  ["GET", "/api/user/manage", "用户列表（admin+）"],
  ["POST", "/api/user/manage", "创建用户"],
  ["PATCH", "/api/user/manage/:id", "更新用户"],
  ["DELETE", "/api/user/manage/:id", "删除用户"],
  ["GET", "/api/alert", "系统公告列表"],
  ["POST", "/api/alert", "创建系统公告（admin+）"],
  ["PATCH", "/api/alert/:id", "更新公告"],
  ["DELETE", "/api/alert/:id", "删除公告"],
  ["GET", "/api/org/info", "我的组织 / 组织详情 ?id="],
  ["POST", "/api/org/info", "创建组织"],
  ["PATCH", "/api/org/info?id=", "更新组织"],
  ["GET", "/api/org/alert?orgId=", "组织公告列表"],
  ["POST", "/api/org/alert", "创建组织公告"],
  ["GET", "/api/org/manage/user?orgId=", "组织用户列表"],
  ["POST", "/api/org/manage/user", "添加组织用户"],
  ["PATCH", "/api/org/manage/user/:id", "更新组织用户"],
  ["DELETE", "/api/org/manage/user/:id", "删除组织用户"],
  ["POST", "/api/org/manage/point/exec", "添加/归档积分"],
  ["POST", "/api/org/manage/point/exec-batch", "批量添加积分（集合提交，单请求）"],
  ["GET", "/api/org/manage/point/template?orgId=", "积分模板列表"],
  ["POST", "/api/org/manage/point/template", "创建积分模板"],
  ["PATCH", "/api/org/manage/point/template/:id", "更新积分模板"],
  ["DELETE", "/api/org/manage/point/template/:id", "删除积分模板"],
  ["GET", "/api/org/manage/exec?orgId=", "执行预设列表"],
  ["POST", "/api/org/manage/exec", "创建执行预设"],
  ["PATCH", "/api/org/manage/exec/:id", "更新执行预设"],
  ["DELETE", "/api/org/manage/exec/:id", "删除执行预设"],
  ["GET", "/api/org/manage/group?orgId=", "组预设列表（含成员）"],
  ["POST", "/api/org/manage/group", "创建组预设"],
  ["PATCH", "/api/org/manage/group/:id", "更新组预设"],
  ["DELETE", "/api/org/manage/group/:id", "删除组预设"],
  ["POST", "/api/org/manage/group/:id/member", "添加组成员"],
  ["DELETE", "/api/org/manage/group/:id/member/:memberId", "移除组成员"],
  ["GET", "/api/system/config", "系统配置（superadmin）"],
  ["PUT", "/api/system/config", "设置系统配置"],
  ["GET", "/api/system/cfg", "公共配置（公开读）"],
  ["PUT", "/api/system/cfg", "设置公共配置（admin+）"],
] as const;

export default function Home() {
  return (
    <main style={{ padding: 32, maxWidth: 900, margin: "0 auto" }}>
      <h1>组织与积分管理系统 · API</h1>
      <p>
        后端已就绪。测试账号见 <code>npm run db:seed</code> 输出。
      </p>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 14 }}>
        <thead>
          <tr style={{ textAlign: "left", background: "#f5f5f5" }}>
            <th style={{ padding: 6, border: "1px solid #ddd" }}>方法</th>
            <th style={{ padding: 6, border: "1px solid #ddd" }}>路径</th>
            <th style={{ padding: 6, border: "1px solid #ddd" }}>说明</th>
          </tr>
        </thead>
        <tbody>
          {routes.map(([method, path, desc]) => (
            <tr key={method + path}>
              <td style={{ padding: 6, border: "1px solid #ddd" }}>
                <strong>{method}</strong>
              </td>
              <td style={{ padding: 6, border: "1px solid #ddd" }}>
                <code>{path}</code>
              </td>
              <td style={{ padding: 6, border: "1px solid #ddd" }}>{desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
