import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  StackProps,
  aws_backup as backup,
  aws_certificatemanager as acm,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as cwActions,
  aws_ec2 as ec2,
  aws_ecr as ecr,
  aws_ecs as ecs,
  aws_ecs_patterns as patterns,
  aws_elasticloadbalancingv2 as elbv2,
  aws_events as events,
  aws_logs as logs,
  aws_rds as rds,
  aws_s3 as s3,
  aws_secretsmanager as sm,
  aws_sns as sns,
  aws_sns_subscriptions as subs,
} from 'aws-cdk-lib';
import { Construct } from 'constructs';

export type Stage = 'staging' | 'production';

/** Everything that differs between staging and production. */
export interface StageSettings {
  stage: Stage;
  /** e.g. api.payandsave.lk; the certificate must cover it. */
  domainName: string;
  certificateArn: string;
  alarmEmail: string;
  /** Image tag in the shared ECR repository (git sha from CI). */
  imageTag: string;
  /** Region that receives a copy of every database backup (DR). */
  backupRegion: string;
  /** Plain settings handed to the API (non-secret); must include EMAIL_FROM and CORS_ORIGINS. */
  appEnvironment: Record<string, string>;
}

const PROD = (s: StageSettings) => s.stage === 'production';

/** The shared image repository, deployed once before any stage. */
export class PayAndSaveRegistryStack extends Stack {
  readonly repository: ecr.Repository;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    this.repository = new ecr.Repository(this, 'Api', {
      repositoryName: 'payandsave-api',
      imageScanOnPush: true,
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ maxImageCount: 50, description: 'keep the last 50 builds' }],
    });
  }
}

/** Disaster-recovery vault in the second region; receives backup copies. */
export class PayAndSaveDrVaultStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps & { stage: Stage }) {
    super(scope, id, props);
    new backup.BackupVault(this, 'Vault', {
      backupVaultName: `payandsave-${props.stage}-dr`,
      removalPolicy: RemovalPolicy.RETAIN,
    });
  }
}

/**
 * One stage of Pay&Save (CNFR-01/02/07/12): private PostgreSQL 16 with
 * point-in-time recovery, the API on Fargate behind HTTPS, encrypted
 * backups copied to a second region, a write-once bucket for ledger
 * exports, JSON logs and alarms that email the on-call person.
 */
export class PayAndSaveStack extends Stack {
  constructor(
    scope: Construct,
    id: string,
    props: StackProps & { settings: StageSettings; repository: ecr.IRepository },
  ) {
    super(scope, id, props);
    const s = props.settings;
    const prod = PROD(s);
    for (const k of ['EMAIL_FROM', 'CORS_ORIGINS'])
      if (!s.appEnvironment[k]) throw new Error(`${s.stage}: set ${k} in the "${s.stage}Env" context`);

    // ---------- network ----------
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: prod ? 2 : 1,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });

    // ---------- database ----------
    const params = new rds.ParameterGroup(this, 'DbParams', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      parameters: { 'rds.force_ssl': '1', log_min_duration_statement: '1000' },
    });
    const db = new rds.DatabaseInstance(this, 'Db', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      instanceType: prod
        ? ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MEDIUM)
        : ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      multiAz: prod,
      databaseName: 'payandsave',
      // URL-safe password: the container builds DATABASE_URL from these fields
      credentials: rds.Credentials.fromGeneratedSecret('payandsave', {
        excludeCharacters: ' %+~`#$&*()|[]{}:;<>?!\'/@"\\=,.^',
      }),
      parameterGroup: params,
      allocatedStorage: 20,
      maxAllocatedStorage: prod ? 200 : 50,
      storageEncrypted: true,
      backupRetention: Duration.days(prod ? 14 : 7), // point-in-time recovery window
      deletionProtection: prod,
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.SNAPSHOT,
      enablePerformanceInsights: true,
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_MONTH,
      autoMinorVersionUpgrade: true,
      publiclyAccessible: false,
    });

    // ---------- ledger exports (write once, CNFR-02/03) ----------
    const exports = new s3.Bucket(this, 'LedgerExports', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      objectLockEnabled: true,
      objectLockDefaultRetention: s3.ObjectLockRetention.governance(Duration.days(prod ? 2557 : 30)),
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: false,
    });

    // ---------- secrets ----------
    // Created once by hand (see infra/README): JWT and PII keys, gateway keys.
    const appSecret = sm.Secret.fromSecretNameV2(this, 'AppSecret', `payandsave/${s.stage}/app`);
    const fromApp = (field: string) => ecs.Secret.fromSecretsManager(appSecret, field);
    const fromDb = (field: string) => ecs.Secret.fromSecretsManager(db.secret!, field);

    // ---------- API ----------
    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
      containerInsightsV2: prod ? ecs.ContainerInsights.ENABLED : ecs.ContainerInsights.DISABLED,
    });
    const logGroup = new logs.LogGroup(this, 'ApiLogs', {
      retention: prod ? logs.RetentionDays.THREE_MONTHS : logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const api = new patterns.ApplicationLoadBalancedFargateService(this, 'Api', {
      cluster,
      desiredCount: prod ? 2 : 1,
      cpu: 512,
      memoryLimitMiB: 1024,
      publicLoadBalancer: true,
      certificate: acm.Certificate.fromCertificateArn(this, 'Cert', s.certificateArn),
      redirectHTTP: true,
      sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
      circuitBreaker: { rollback: true },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: Duration.seconds(120),
      taskSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      taskImageOptions: {
        image: ecs.ContainerImage.fromEcrRepository(props.repository, s.imageTag),
        containerPort: 3000,
        logDriver: ecs.LogDrivers.awsLogs({ streamPrefix: 'api', logGroup }),
        environment: {
          NODE_ENV: 'production',
          APP_ENV: s.stage,
          APP_RELEASE: s.imageTag,
          LOG_FORMAT: 'json',
          PUBLIC_BASE_URL: `https://${s.domainName}`,
          LEDGER_EXPORT_BUCKET: exports.bucketName,
          ...s.appEnvironment,
        },
        secrets: {
          DB_HOST: fromDb('host'),
          DB_PORT: fromDb('port'),
          DB_NAME: fromDb('dbname'),
          DB_USER: fromDb('username'),
          DB_PASSWORD: fromDb('password'),
          JWT_ACCESS_SECRET: fromApp('JWT_ACCESS_SECRET'),
          JWT_REFRESH_SECRET: fromApp('JWT_REFRESH_SECRET'),
          PII_ENCRYPTION_KEY: fromApp('PII_ENCRYPTION_KEY'),
          PII_HMAC_KEY: fromApp('PII_HMAC_KEY'),
          NOTIFYLK_USER_ID: fromApp('NOTIFYLK_USER_ID'),
          NOTIFYLK_API_KEY: fromApp('NOTIFYLK_API_KEY'),
          SMTP_USER: fromApp('SMTP_USER'),
          SMTP_PASS: fromApp('SMTP_PASS'),
          FCM_SERVICE_ACCOUNT_BASE64: fromApp('FCM_SERVICE_ACCOUNT_BASE64'),
          SENTRY_DSN: fromApp('SENTRY_DSN'),
        },
      },
    });
    api.targetGroup.configureHealthCheck({
      path: '/health/ready',
      healthyHttpCodes: '200',
      interval: Duration.seconds(15),
      healthyThresholdCount: 2,
      unhealthyThresholdCount: 3,
    });
    api.targetGroup.setAttribute('deregistration_delay.timeout_seconds', '30');
    db.connections.allowDefaultPortFrom(api.service, 'API to PostgreSQL');
    exports.grantPut(api.taskDefinition.taskRole);

    const scaling = api.service.autoScaleTaskCount({ minCapacity: prod ? 2 : 1, maxCapacity: prod ? 6 : 2 });
    scaling.scaleOnCpuUtilization('Cpu', { targetUtilizationPercent: 60 });

    // ---------- backups: daily, copied to the second region ----------
    const plan = new backup.BackupPlan(this, 'BackupPlan', { backupPlanName: `payandsave-${s.stage}` });
    plan.addRule(
      new backup.BackupPlanRule({
        ruleName: 'daily',
        scheduleExpression: events.Schedule.cron({ hour: '20', minute: '30' }), // 02:00 in Sri Lanka
        deleteAfter: Duration.days(prod ? 35 : 7),
        copyActions: prod
          ? [
              {
                destinationBackupVault: backup.BackupVault.fromBackupVaultArn(
                  this,
                  'DrVault',
                  `arn:aws:backup:${s.backupRegion}:${this.account}:backup-vault:payandsave-${s.stage}-dr`,
                ),
                deleteAfter: Duration.days(35),
              },
            ]
          : [],
      }),
    );
    plan.addSelection('Db', { resources: [backup.BackupResource.fromRdsDatabaseInstance(db)] });

    // ---------- alarms ----------
    const topic = new sns.Topic(this, 'Alarms', { displayName: `Pay&Save ${s.stage} alarms` });
    topic.addSubscription(new subs.EmailSubscription(s.alarmEmail));
    const alarm = (
      name: string,
      metric: cw.IMetric,
      threshold: number,
      desc: string,
      periods = 2,
      comparisonOperator = cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    ) =>
      new cw.Alarm(this, name, {
        metric,
        threshold,
        comparisonOperator,
        evaluationPeriods: periods,
        datapointsToAlarm: periods,
        alarmDescription: desc,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cwActions.SnsAction(topic));

    const lb = api.loadBalancer.metrics;
    const tg = api.targetGroup.metrics;
    alarm('Api5xx', lb.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: Duration.minutes(5), statistic: 'Sum' }), 10, 'More than 10 server errors in 5 minutes');
    alarm('ApiLatency', tg.targetResponseTime({ period: Duration.minutes(5), statistic: 'p95' }), 1.5, 'p95 response time above 1.5 s', 3);
    alarm('ApiUnhealthy', tg.unhealthyHostCount({ period: Duration.minutes(1), statistic: 'Maximum' }), 1, 'An API task failed its health check', 3);
    alarm('ApiCpu', api.service.metricCpuUtilization({ period: Duration.minutes(5) }), 80, 'API CPU above 80 %', 3);
    alarm('DbCpu', db.metricCPUUtilization({ period: Duration.minutes(5) }), 80, 'Database CPU above 80 %', 3);
    alarm(
      'DbStorage',
      db.metricFreeStorageSpace({ period: Duration.minutes(15) }),
      5 * 1024 ** 3,
      'Less than 5 GB free on the database',
      1,
      cw.ComparisonOperator.LESS_THAN_THRESHOLD,
    );
    alarm('DbConnections', db.metricDatabaseConnections({ period: Duration.minutes(5) }), prod ? 150 : 60, 'Database connections close to the limit', 3);

    // ---------- ledger export health (stable words logged by the API) ----------
    const namespace = `PayAndSave/${s.stage}`;
    const logMetric = (name: string, term: string) => {
      new logs.MetricFilter(this, `${name}Filter`, {
        logGroup,
        metricNamespace: namespace,
        metricName: name,
        // quoted: CloudWatch splits unquoted terms at underscores
        filterPattern: logs.FilterPattern.literal(`"${term}"`),
        metricValue: '1',
      });
      return (period: Duration) => new cw.Metric({ namespace, metricName: name, period, statistic: 'Sum' });
    };
    const integrity = logMetric('LedgerIntegrityBroken', 'ledger_integrity_broken');
    const exportFailed = logMetric('LedgerExportFailed', 'ledger_export_failed');
    const exportDone = logMetric('LedgerExportDone', 'ledger_export_done');
    alarm('LedgerIntegrity', integrity(Duration.hours(1)), 1, 'A circle failed its nightly hash-chain re-walk: freeze it and investigate', 1);
    alarm('LedgerExportError', exportFailed(Duration.hours(1)), 1, 'The nightly ledger export failed; it retries the next night', 1);
    // no successful export in a day: the job is not running at all
    new cw.Alarm(this, 'LedgerExportMissing', {
      metric: exportDone(Duration.days(1)),
      threshold: 1,
      comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 1,
      alarmDescription: 'No ledger export finished in the last 24 hours',
      treatMissingData: cw.TreatMissingData.BREACHING,
    }).addAlarmAction(new cwActions.SnsAction(topic));

    new CfnOutput(this, 'ApiUrl', { value: `https://${s.domainName}` });
    new CfnOutput(this, 'LoadBalancerDns', { value: api.loadBalancer.loadBalancerDnsName, description: 'Point the domain (CNAME/alias) here' });
    new CfnOutput(this, 'LedgerExportBucket', { value: exports.bucketName });
    new CfnOutput(this, 'DbSecretArn', { value: db.secret!.secretArn });
  }
}
