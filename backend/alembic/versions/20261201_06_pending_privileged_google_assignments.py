"""Add administrator-provisioned pending privileged Google assignments.

Revision ID: 20261201_06
Revises: 20261129_05
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261201_06"
down_revision: Union[str, Sequence[str], None] = "20261129_05"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "privileged_google_assignments",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("approved_email", sa.String(length=254), nullable=False),
        sa.Column("intended_role", sa.String(length=20), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("issuer", sa.String(length=255), nullable=True),
        sa.Column("subject", sa.String(length=255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("activated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", name="uq_privileged_google_assignment_user"),
        sa.UniqueConstraint("provider", "approved_email", name="uq_privileged_google_assignment_email"),
        sa.UniqueConstraint("provider", "issuer", "subject", name="uq_privileged_google_assignment_subject"),
    )


def downgrade() -> None:
    op.drop_table("privileged_google_assignments")
