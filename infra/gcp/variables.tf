variable "project_id" {
  description = "GCP project ID that owns the deployment."
  type        = string
}

variable "region" {
  description = "GCP region for regional resources."
  type        = string
  default     = "us-central1"
}

variable "service_name" {
  description = "Cloud Run service name. Must be 49 characters or less."
  type        = string
  default     = "codeshare"

  validation {
    condition     = length(var.service_name) <= 49 && can(regex("^[a-z][a-z0-9-]*[a-z0-9]$", var.service_name))
    error_message = "service_name must be a valid Cloud Run service name."
  }
}

variable "runtime_service_account_id" {
  description = "Runtime service account ID. Must be 30 characters or less."
  type        = string
  default     = "codeshare-runtime"
}

variable "deployer_service_account_id" {
  description = "GitHub Actions deployer service account ID. Must be 30 characters or less."
  type        = string
  default     = "codeshare-deployer"
}

variable "github_workload_identity_pool_id" {
  description = "Workload Identity Pool ID for GitHub Actions."
  type        = string
  default     = "codeshare-github"
}

variable "github_workload_identity_provider_id" {
  description = "Workload Identity Pool Provider ID for this repository."
  type        = string
  default     = "github"
}

variable "environment" {
  description = "Deployment environment label."
  type        = string
  default     = "production"
}

variable "github_owner" {
  description = "GitHub owner or organization allowed to federate into GCP."
  type        = string
}

variable "github_repo" {
  description = "GitHub repository name allowed to federate into GCP."
  type        = string
}

variable "container_image" {
  description = "Initial image for Cloud Run. CD replaces this with a digest-pinned app image."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "enable_cloud_run_service" {
  description = "Creates the Cloud Run service and migration job when true."
  type        = bool
  default     = false
}

variable "allow_unauthenticated" {
  description = "Whether the Cloud Run service should be publicly invokable."
  type        = bool
  default     = true
}

variable "deletion_protection" {
  description = "Protect stateful and serving resources from accidental deletion."
  type        = bool
  default     = true
}

variable "artifact_repository_id" {
  description = "Artifact Registry repository ID for application images."
  type        = string
  default     = "codeshare"
}

variable "vpc_cidr" {
  description = "Direct VPC egress subnet range. Cloud Run requires /26 or larger."
  type        = string
  default     = "10.20.0.0/26"
}

variable "private_service_access_cidr_prefix" {
  description = "Prefix length for private service access allocation."
  type        = number
  default     = 20
}

variable "postgres_version" {
  description = "Cloud SQL PostgreSQL database version."
  type        = string
  default     = "POSTGRES_17"
}

variable "database_name" {
  description = "Application database name."
  type        = string
  default     = "codeshare"
}

variable "database_user" {
  description = "Application database user."
  type        = string
  default     = "codeshare_app"
}

variable "cloud_sql_tier" {
  description = "Cloud SQL machine tier."
  type        = string
  default     = "db-custom-1-3840"
}

variable "cloud_sql_edition" {
  description = "Cloud SQL edition. ENTERPRISE keeps the small custom tier valid; ENTERPRISE_PLUS requires db-perf-optimized or C4A tiers."
  type        = string
  default     = "ENTERPRISE"

  validation {
    condition     = contains(["ENTERPRISE", "ENTERPRISE_PLUS"], var.cloud_sql_edition)
    error_message = "cloud_sql_edition must be ENTERPRISE or ENTERPRISE_PLUS."
  }
}

variable "cloud_sql_availability_type" {
  description = "Cloud SQL availability type. Use REGIONAL for HA."
  type        = string
  default     = "REGIONAL"
}

variable "cloud_sql_disk_size_gb" {
  description = "Initial Cloud SQL disk size in GB."
  type        = number
  default     = 20
}

variable "redis_tier" {
  description = "Memorystore Redis tier."
  type        = string
  default     = "STANDARD_HA"
}

variable "redis_memory_size_gb" {
  description = "Memorystore Redis memory size in GB."
  type        = number
  default     = 1
}

variable "redis_version" {
  description = "Memorystore Redis version."
  type        = string
  default     = "REDIS_7_0"
}

variable "min_instances" {
  description = "Minimum Cloud Run instances."
  type        = number
  default     = 1
}

variable "max_instances" {
  description = "Maximum Cloud Run instances."
  type        = number
  default     = 1
}

variable "container_cpu" {
  description = "Cloud Run CPU limit."
  type        = string
  default     = "1"
}

variable "container_memory" {
  description = "Cloud Run memory limit."
  type        = string
  default     = "1Gi"
}

variable "cloud_run_concurrency" {
  description = "Maximum concurrent requests per Cloud Run instance."
  type        = number
  default     = 80
}

variable "allowed_origins" {
  description = "Additional cross-origin browser origins. Same-origin Cloud Run traffic is allowed by the app."
  type        = list(string)
  default     = []
}

variable "judge0_api_url" {
  description = "Judge0 API base URL."
  type        = string
  default     = "https://judge0-ce.p.rapidapi.com"
}

variable "judge0_daily_limit" {
  description = "Daily Judge0 execution limit."
  type        = number
  default     = 100
}

variable "judge0_api_key_secret_version" {
  description = "Secret Manager version for the Judge0 API key."
  type        = string
  default     = "latest"
}

variable "enable_groq_api_key_secret" {
  description = "Inject GROQ_API_KEY from Secret Manager."
  type        = bool
  default     = false
}

variable "groq_api_key_secret_version" {
  description = "Secret Manager version for GROQ_API_KEY."
  type        = string
  default     = "latest"
}

variable "enable_private_access" {
  description = "Enable private access mode in the app."
  type        = bool
  default     = false
}

variable "access_session_secret_version" {
  description = "Secret Manager version for ACCESS_SESSION_SECRET."
  type        = string
  default     = "latest"
}
