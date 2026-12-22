# JDBC 连接信息

| 环境 | 数据库名 | 用户名 | Schema | JDBC URL |
|---|---|---|---|---|
| 生产 | orders_prod | orders_app | public | jdbc:postgresql://db-prod-01.internal.example.com:5432/orders_prod?ssl=true&sslmode=verify-full&ApplicationName=orders-service |
| 预发 | orders_staging | orders_app | public | jdbc:postgresql://db-staging-01.internal.example.com:5432/orders_staging?ssl=true&sslmode=verify-full&ApplicationName=orders-service |
| 开发 | orders_dev | orders_dev | public | jdbc:postgresql://localhost:5432/orders_dev |
