# ERP M1 瘦采集器镜像（多阶段：Maven 编译 → JRE 运行，零本地 Java 依赖）
FROM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /src
COPY pom.xml .
RUN mvn -q -B dependency:go-offline
COPY src ./src
RUN mvn -q -B package -DskipTests

FROM eclipse-temurin:17-jre
WORKDIR /app
COPY --from=build /src/target/erp-collector-0.1.0.jar /app/erp-collector.jar
# 默认关闭：ERP_SYNC_ENABLED=true 才工作；凭据全部走环境变量
CMD ["java", "-Duser.timezone=GMT+08:00", "-jar", "/app/erp-collector.jar"]
