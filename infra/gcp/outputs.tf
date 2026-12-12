output "artifact_registry_repository" {
  description = "Artifact Registry repository path."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.app.repository_id}"
}

output "artifact_registry_repository_id" {
  description = "Artifact Registry repository ID for GitHub Actions."
  value       = google_artifact_registry_repository.app.repository_id
}

output "cloud_run_service_url" {
  description = "Cloud Run service URL after enable_cloud_run_service is true."
  value       = try(google_cloud_run_v2_service.app[0].uri, null)
}

output "runtime_service_account" {
  description = "Cloud Run runtime service account email."
  value       = google_service_account.runtime.email
}

output "deployer_service_account" {
  description = "GitHub Actions deployer service account email."
  value       = google_service_account.deployer.email
}

output "workload_identity_provider" {
  description = "Workload Identity Provider resource name for google-github-actions/auth."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "cloud_run_service_agent" {
  description = "Google-managed Cloud Run service agent used for Direct VPC egress and Artifact Registry pulls."
  value       = google_project_service_identity.cloud_run.email
}

output "secret_ids" {
  description = "Secret Manager secret IDs. Terraform writes database_url. Add a redis_url version before the service starts, and versions for the others before enabling them."
  value       = local.secret_ids
}

output "migration_job_name" {
  description = "Cloud Run migration job name after enable_cloud_run_service is true."
  value       = try(google_cloud_run_v2_job.migrate[0].name, null)
}

output "seed_job_name" {
  description = "Cloud Run seed job name after enable_cloud_run_service is true."
  value       = try(google_cloud_run_v2_job.seed[0].name, null)
}
