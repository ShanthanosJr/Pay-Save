import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { PayAndSaveRegistryStack, PayAndSaveStack, Stage } from '../lib/payandsave-stack';

const env = { account: '111111111111', region: 'ap-south-1' };

function synth(stage: Stage): Template {
  const app = new App();
  const registry = new PayAndSaveRegistryStack(app, 'Registry', { env });
  const stack = new PayAndSaveStack(app, `Stack-${stage}`, {
    env,
    repository: registry.repository,
    settings: {
      stage,
      domainName: 'api.example.com',
      certificateArn: 'arn:aws:acm:ap-south-1:111111111111:certificate/abc',
      alarmEmail: 'ops@example.com',
      imageTag: 'abc123',
      backupRegion: 'ap-southeast-1',
      appEnvironment: { EMAIL_FROM: 'x <x@example.com>', CORS_ORIGINS: 'https://app.example.com', PUSH_PROVIDER: 'fcm' },
    },
  });
  return Template.fromStack(stack);
}

describe('production', () => {
  const t = synth('production');

  it('runs PostgreSQL 16 privately, encrypted, multi-AZ, protected, with PITR', () => {
    t.hasResourceProperties('AWS::RDS::DBInstance', {
      Engine: 'postgres',
      EngineVersion: Match.stringLikeRegexp('^16'),
      MultiAZ: true,
      StorageEncrypted: true,
      DeletionProtection: true,
      PubliclyAccessible: false,
      BackupRetentionPeriod: 14,
    });
    t.hasResourceProperties('AWS::RDS::DBParameterGroup', {
      Parameters: Match.objectLike({ 'rds.force_ssl': '1' }),
    });
  });

  it('serves the API over HTTPS only, checks readiness, rolls back bad deploys', () => {
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', { Protocol: 'HTTPS', Port: 443 });
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Protocol: 'HTTP',
      DefaultActions: [Match.objectLike({ Type: 'redirect' })],
    });
    t.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', { HealthCheckPath: '/health/ready' });
    t.hasResourceProperties('AWS::ECS::Service', {
      DesiredCount: 2,
      DeploymentConfiguration: Match.objectLike({
        DeploymentCircuitBreaker: { Enable: true, Rollback: true },
        MinimumHealthyPercent: 100,
      }),
    });
  });

  it('passes secrets as secrets, never as plain environment', () => {
    const defs = t.findResources('AWS::ECS::TaskDefinition');
    const container = Object.values(defs)[0].Properties.ContainerDefinitions[0];
    const plain = (container.Environment as { Name: string }[]).map((e) => e.Name);
    const secret = (container.Secrets as { Name: string }[]).map((e) => e.Name);
    for (const k of ['JWT_ACCESS_SECRET', 'PII_ENCRYPTION_KEY', 'DB_PASSWORD', 'FCM_SERVICE_ACCOUNT_BASE64']) {
      expect(secret).toContain(k);
      expect(plain).not.toContain(k);
    }
    expect(plain).toEqual(expect.arrayContaining(['NODE_ENV', 'LOG_FORMAT', 'PUBLIC_BASE_URL', 'APP_RELEASE']));
  });

  it('copies daily backups to the second region and keeps ledger exports write-once', () => {
    t.hasResourceProperties('AWS::Backup::BackupPlan', {
      BackupPlan: Match.objectLike({
        BackupPlanRule: [
          Match.objectLike({
            CopyActions: [Match.objectLike({ DestinationBackupVaultArn: Match.anyValue() })],
          }),
        ],
      }),
    });
    t.hasResourceProperties('AWS::S3::Bucket', {
      ObjectLockEnabled: true,
      ObjectLockConfiguration: Match.objectLike({
        Rule: { DefaultRetention: Match.objectLike({ Mode: 'GOVERNANCE' }) },
      }),
    });
  });

  it('pages someone for errors, latency, health, CPU, storage and connections', () => {
    expect(Object.keys(t.findResources('AWS::CloudWatch::Alarm'))).toHaveLength(10);
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'FreeStorageSpace',
      ComparisonOperator: 'LessThanThreshold',
    });
    t.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'ops@example.com' });
  });

  it('alarms when the nightly ledger export fails, stops, or finds a broken chain', () => {
    t.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: '"ledger_integrity_broken"',
      MetricTransformations: [Match.objectLike({ MetricName: 'LedgerIntegrityBroken', MetricValue: '1' })],
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'LedgerExportDone',
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'breaching',
      Period: 86400,
    });
  });
});

describe('staging', () => {
  const t = synth('staging');

  it('is smaller and cheaper, without the cross-region copy', () => {
    t.hasResourceProperties('AWS::RDS::DBInstance', { MultiAZ: false, DeletionProtection: false });
    t.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 1 });
    const plan = Object.values(t.findResources('AWS::Backup::BackupPlan'))[0];
    const rules = plan.Properties.BackupPlan.BackupPlanRule as { CopyActions?: unknown[] }[];
    expect(rules.every((r) => !r.CopyActions || r.CopyActions.length === 0)).toBe(true);
  });

  it('refuses to synthesize without EMAIL_FROM and CORS_ORIGINS', () => {
    const app = new App();
    const registry = new PayAndSaveRegistryStack(app, 'R', { env });
    expect(
      () =>
        new PayAndSaveStack(app, 'S', {
          env,
          repository: registry.repository,
          settings: {
            stage: 'staging',
            domainName: 'a.example.com',
            certificateArn: 'arn:aws:acm:ap-south-1:111111111111:certificate/abc',
            alarmEmail: 'ops@example.com',
            imageTag: 't',
            backupRegion: 'ap-southeast-1',
            appEnvironment: {},
          },
        }),
    ).toThrow(/EMAIL_FROM/);
  });
});
